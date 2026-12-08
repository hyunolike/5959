package com.ogu.notification.push

import com.ogu.member.MemberApi
import com.ogu.notification.domain.Notification
import com.ogu.notification.domain.NotificationRepository
import com.ogu.notification.domain.NotificationType
import com.ogu.post.PostApi
import com.ogu.post.PostSummary
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import tools.jackson.databind.json.JsonMapper
import java.time.Instant
import java.util.UUID

class PushNotificationListenerTest {
    @Test
    fun `support notice for a hidden own post still reaches the author`() {
        val receiver = 7L
        val post = 123L
        val session = UUID.randomUUID()
        val notifications = mock(NotificationRepository::class.java)
        val subscriptions = mock(PushSubscriptionRepository::class.java)
        val members = mock(MemberApi::class.java)
        val posts = mock(PostApi::class.java)
        val subscription =
            PushSubscription(
                "hash",
                receiver,
                session,
                "https://fcm.googleapis.com/token",
                "key",
                "auth",
            )
        val now = Instant.now()
        val notice =
            Notification(
                1,
                receiver,
                NotificationType.SUPPORT_NOTICE,
                post,
                null,
                null,
                null,
                1,
                "support-1",
                5,
                null,
                now,
                now,
            )
        `when`(notifications.findAfterSeq(receiver, 4, 1)).thenReturn(listOf(notice))
        `when`(posts.findForViewer(post, receiver)).thenReturn(mock(PostSummary::class.java))
        `when`(subscriptions.forMember(receiver)).thenReturn(listOf(subscription))
        `when`(subscriptions.forSession(receiver, session)).thenReturn(subscription)
        `when`(members.activeSessionIds(receiver, listOf(session))).thenReturn(setOf(session))
        val delivered = mutableListOf<String>()
        val transport =
            object : PushTransport {
                override fun send(
                    subscription: PushSubscription,
                    payload: ByteArray,
                ): Int {
                    delivered += payload.toString(Charsets.UTF_8)
                    return 201
                }
            }
        val listener =
            PushNotificationListener(
                PushSettings(true, "key", "private", "https://example.com"),
                notifications,
                subscriptions,
                members,
                posts,
                transport,
                JsonMapper.builder().build(),
            )

        listener.on(PushNotificationRequested(receiver, 5))

        assertThat(delivered).hasSize(1)
        assertThat(delivered.single()).contains("새 알림이 도착했어요", "/post/123")
    }
}
