"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import {
  deletePushSubscription,
  getPushConfiguration,
  savePushSubscription,
  type PushConfiguration,
} from "../api/push-api";

import {
  getPushSupport,
  preparePushRegistration,
  subscribeWithKey,
  subscriptionUsesKey,
  type PushSupport,
} from "./browser";

const RETRY_MESSAGE = "알림 설정을 변경하지 못했어요. 다시 시도해주세요.";
type Action =
  | { kind: "enable"; permission: Promise<NotificationPermission> }
  | { kind: "disable" };

export function usePushSettings(memberId: number) {
  const client = useQueryClient();
  const queryKey = ["push-notifications", memberId];
  const [support, setSupport] = useState<PushSupport>();
  const [permission, setPermission] =
    useState<NotificationPermission>("default");
  const [prepared, setPrepared] = useState<{
    registration: ServiceWorkerRegistration;
    subscription: PushSubscription | null;
  }>();
  const [error, setError] = useState<string>();
  const [setupError, setSetupError] = useState(false);
  const [cleanupNeeded, setCleanupNeeded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const config = useQuery({
    queryKey,
    queryFn: ({ signal }) => getPushConfiguration(signal),
    enabled: support === "supported",
    retry: false,
    gcTime: 0,
    refetchOnMount: "always",
    staleTime: 0,
  });

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    // 브라우저 전역은 hydration이 끝난 뒤 읽는다. 해제된 계정에는 결과를 반영하지 않는다.
    Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      const detected = getPushSupport();
      setSupport(detected);
      if (detected !== "supported") return;
      setPermission(Notification.permission);
      setPrepared(undefined);
      setSetupError(false);
      return preparePushRegistration(controller.signal)
        .then(async (registration) => ({
          registration,
          subscription: await registration.pushManager.getSubscription(),
        }))
        .then((value) => {
          if (!controller.signal.aborted) setPrepared(value);
        })
        .catch(() => {
          if (!controller.signal.aborted) setSetupError(true);
        });
    });
    return () => controller.abort();
  }, [attempt]);

  const mutation = useMutation({
    mutationKey: ["push-notifications", memberId],
    mutationFn: async (action: Action) => {
      const signal = lifetime.current!.signal;
      if (signal.aborted || !prepared) return;
      setError(undefined);
      if (action.kind === "enable") {
        const granted = await action.permission;
        if (signal.aborted) return;
        setPermission(granted);
        if (granted !== "granted") return;
        const key = config.data?.publicKey;
        if (!config.data?.enabled || !key) throw new Error(RETRY_MESSAGE);
        const { subscription, created } = await subscribeWithKey(
          prepared.registration,
          key,
          signal,
        );
        try {
          if (signal.aborted) {
            // 다른 계정이 같은 브라우저 구독을 이미 연결했을 수 있다.
            // 떠난 계정의 비동기 작업은 브라우저 구독도 변경하지 않는다.
            return;
          }
          await savePushSubscription(subscription, signal);
        } catch (failure) {
          if (created && !signal.aborted) {
            try {
              await subscription.unsubscribe();
            } catch {
              /* 다음 명시적 동작에서 남은 연결을 다시 확인한다. */
            }
          }
          if (!signal.aborted) {
            const remaining =
              await prepared.registration.pushManager.getSubscription();
            if (!signal.aborted)
              setPrepared({ ...prepared, subscription: remaining });
          }
          throw failure;
        }
        if (signal.aborted) return;
        setCleanupNeeded(false);
        setPrepared({ ...prepared, subscription });
        client.setQueryData<PushConfiguration>(queryKey, {
          ...config.data,
          subscribed: true,
          endpoint: subscription.endpoint,
        });
      } else {
        // 서버 연결부터 끊어 브라우저 해제 실패에도 새 알림이 발송되지 않게 한다.
        await deletePushSubscription(signal);
        if (signal.aborted) return;
        client.setQueryData<PushConfiguration>(
          queryKey,
          (previous) =>
            previous && { ...previous, subscribed: false, endpoint: null },
        );
        try {
          const subscription =
            await prepared.registration.pushManager.getSubscription();
          if (signal.aborted) return;
          if (subscription && !(await subscription.unsubscribe()))
            throw new Error("unsubscribe failed");
          if (signal.aborted) return;
          setPrepared({ ...prepared, subscription: null });
          setCleanupNeeded(false);
        } catch {
          if (!signal.aborted) {
            setCleanupNeeded(true);
            setError(
              "서버 알림은 꺼졌지만 기기 연결을 정리하지 못했어요. 다시 시도해주세요.",
            );
          }
        }
      }
    },
    onError: () => {
      if (!lifetime.current?.signal.aborted) setError(RETRY_MESSAGE);
    },
  });

  const enabled = !!(
    config.data?.subscribed &&
    permission === "granted" &&
    prepared?.subscription &&
    config.data.publicKey &&
    subscriptionUsesKey(prepared.subscription, config.data.publicKey) &&
    config.data.endpoint === prepared.subscription.endpoint
  );
  const enable = () => {
    if (
      mutation.isPending ||
      !prepared ||
      !config.data?.enabled ||
      !config.data.publicKey
    )
      return;
    try {
      // iOS의 user activation을 유지하기 위해 await나 mutation보다 먼저 직접 부른다.
      const pending =
        Notification.permission === "default"
          ? Notification.requestPermission()
          : Promise.resolve(Notification.permission);
      mutation.mutate({ kind: "enable", permission: pending });
    } catch {
      setError(RETRY_MESSAGE);
    }
  };
  const disable = () => {
    if (!mutation.isPending) mutation.mutate({ kind: "disable" });
  };
  const retry = () => {
    setError(undefined);
    setAttempt((value) => value + 1);
    void config.refetch();
  };

  return {
    support,
    permission,
    enabled,
    serverDisabled:
      !!config.data && (!config.data.enabled || !config.data.publicKey),
    loading:
      !support ||
      (support === "supported" &&
        (config.isPending || !prepared) &&
        !setupError &&
        !config.isError),
    failed: setupError || config.isError,
    error,
    cleanupNeeded,
    pending: mutation.isPending,
    disabling: mutation.isPending && mutation.variables?.kind === "disable",
    enable,
    disable,
    retry,
  };
}
