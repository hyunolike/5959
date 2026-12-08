package com.ogu.notification.push

import com.ogu.member.MemberApi
import com.ogu.notification.domain.Notification
import com.ogu.notification.domain.NotificationRepository
import com.ogu.notification.domain.NotificationType
import com.ogu.post.PostApi
import org.slf4j.LoggerFactory
import org.springframework.modulith.events.ApplicationModuleListener
import org.springframework.stereotype.Component
import org.springframework.transaction.annotation.Propagation
import tools.jackson.databind.json.JsonMapper
import java.util.UUID

/** Internal commit-bound signal, never processed on the SSE signal executor. */
data class PushNotificationRequested(
    val receiverId: Long,
    val seq: Long,
)

@Component
// Delivery failure is isolated from committed domain writes.
@Suppress("TooGenericExceptionCaught", "LongParameterList")
class PushNotificationListener(
    private val settings: PushSettings,
    private val notifications: NotificationRepository,
    private val subscriptions: PushSubscriptionRepository,
    private val members: MemberApi,
    private val posts: PostApi,
    private val transport: PushTransport,
    private val mapper: JsonMapper,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    @ApplicationModuleListener(propagation = Propagation.NOT_SUPPORTED)
    fun on(event: PushNotificationRequested) {
        if (!settings.enabled) return
        // Best effort: complete this publication even on failure, avoiding automatic replays.
        try {
            deliver(event)
        } catch (exception: Exception) {
            log.warn("Web Push skipped: receiverId={}, failure={}", event.receiverId, exception.javaClass.simpleName)
        }
    }

    private fun deliver(event: PushNotificationRequested) {
        val notification = eligible(event) ?: return
        val registered = subscriptions.forMember(event.receiverId)
        val active = members.activeSessionIds(event.receiverId, registered.map { it.sessionId })
        val payload =
            mapper.writeValueAsBytes(
                mapOf(
                    "title" to "오구오구",
                    "body" to "새 알림이 도착했어요",
                    "tag" to "ogu-notification-${notification.id}",
                    "url" to url(notification),
                ),
            )
        registered.forEach { deliverTo(it, payload, active) }
    }

    private fun eligible(event: PushNotificationRequested): Notification? =
        notifications.findAfterSeq(event.receiverId, event.seq - 1, 1).singleOrNull()?.takeIf {
            it.seq == event.seq && it.readAt == null && visibleToReceiver(it)
        }

    private fun visibleToReceiver(notification: Notification): Boolean =
        notification.postId?.let { posts.findForViewer(it, notification.receiverId) != null } ?: true

    private fun deliverTo(
        subscription: PushSubscription,
        payload: ByteArray,
        active: Set<UUID>,
    ) {
        try {
            if (subscription.sessionId !in active) {
                subscriptions.delete(subscription)
                return
            }
            val current = subscriptions.forSession(subscription.memberId, subscription.sessionId)
            val validSessions = members.activeSessionIds(subscription.memberId, listOf(subscription.sessionId))
            if (current?.hash != subscription.hash || subscription.sessionId !in validSessions) return
            val status = transport.send(subscription, payload)
            if (status == 404 || status == 410) {
                subscriptions.delete(subscription)
            } else if (status !in 200..299) {
                log.warn("Web Push rejected: status={}", status)
            }
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            log.warn("Web Push interrupted")
        } catch (exception: Exception) {
            log.warn("Web Push failed: failure={}", exception.javaClass.simpleName)
        }
    }

    private fun url(notification: Notification): String =
        when {
            notification.postId != null -> "/post/${notification.postId}"
            notification.type == NotificationType.RAID_BOSS_DEFEATED -> "/raid"
            notification.reportWeekStart != null -> "/report/${notification.reportWeekStart}"
            else -> "/notifications"
        }
}
