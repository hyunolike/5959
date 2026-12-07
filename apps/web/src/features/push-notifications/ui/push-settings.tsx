"use client";

import { Button, Card } from "@/shared/ui";

import { usePushSettings } from "../model/use-push-settings";

/** 계정이 바뀌면 준비 중인 브라우저 작업과 로컬 표시 상태도 함께 버린다. */
export function PushSettings({ memberId }: { memberId: number }) {
  return <AccountPushSettings key={memberId} memberId={memberId} />;
}

function AccountPushSettings({ memberId }: { memberId: number }) {
  const state = usePushSettings(memberId);
  let content;
  if (state.support === "ios-install") {
    content = (
      <p>
        iOS 16.4 이상에서 Safari의 공유 버튼을 누르고 ‘홈 화면에 추가’한 뒤 앱을
        열어 알림을 켜주세요.
      </p>
    );
  } else if (state.support === "unsupported") {
    content = (
      <p>
        기기 알림을 지원하지 않는 브라우저예요. 최신 브라우저에서 다시
        확인해주세요.
      </p>
    );
  } else if (state.serverDisabled) {
    content = (
      <p>
        기기 알림을 아직 준비 중이에요. 앱 안의 알림 목록은 계속 확인할 수
        있어요.
      </p>
    );
  } else if (state.permission === "denied") {
    content = (
      <p>
        알림 권한이 차단되어 있어요. 브라우저 설정에서 오구오구의 알림을 허용한
        뒤 다시 열어주세요.
      </p>
    );
  } else if (state.loading) {
    content = <p role="status">알림 설정을 불러오고 있어요.</p>;
  } else if (state.failed) {
    content = (
      <>
        <p role="alert">알림 설정을 불러오지 못했어요. 다시 시도해주세요.</p>
        <Button variant="secondary" onClick={state.retry}>
          다시 시도
        </Button>
      </>
    );
  } else {
    content = (
      <>
        <p aria-live="polite">
          {state.enabled
            ? "이 기기에서 새 알림을 받을 수 있어요."
            : "이 기기의 알림이 꺼져 있어요."}
        </p>
        {state.error && (
          <p role="alert" className="text-danger">
            {state.error}
          </p>
        )}
        <Button
          variant={state.enabled ? "secondary" : "primary"}
          disabled={state.pending}
          onClick={state.enabled ? state.disable : state.enable}
        >
          {state.pending
            ? state.disabling
              ? "알림 끄는 중…"
              : "알림 연결 중…"
            : state.enabled
              ? "기기 알림 끄기"
              : "기기 알림 켜기"}
        </Button>
        {state.cleanupNeeded && (
          <Button
            variant="secondary"
            disabled={state.pending}
            onClick={state.disable}
          >
            연결 정리 다시 시도
          </Button>
        )}
      </>
    );
  }
  return (
    <Card className="flex w-full flex-col gap-3">
      <h2 className="text-body text-fg font-bold">기기 알림</h2>
      <div
        className="text-body-sm text-fg-muted flex flex-col items-start gap-3"
        aria-busy={state.pending || state.loading}
      >
        {content}
      </div>
    </Card>
  );
}
