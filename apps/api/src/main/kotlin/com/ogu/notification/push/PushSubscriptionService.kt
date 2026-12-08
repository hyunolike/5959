package com.ogu.notification.push

import com.ogu.member.MemberApi
import com.ogu.shared.error.BusinessException
import com.ogu.shared.error.ErrorCode
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.util.UUID

class PushState(
    val enabled: Boolean,
    val publicKey: String?,
    val subscribed: Boolean,
    val endpoint: String?,
)

@Service
class PushSubscriptionService(
    private val settings: PushSettings,
    private val repository: PushSubscriptionRepository,
    private val members: MemberApi,
) {
    @Transactional(readOnly = true)
    fun state(
        memberId: Long,
        sessionId: UUID,
    ): PushState {
        val subscription = repository.forSession(memberId, sessionId)
        return PushState(
            settings.enabled,
            settings.publicKey.takeIf { settings.enabled },
            settings.enabled && subscription != null,
            subscription?.endpoint,
        )
    }

    @Transactional
    fun subscribe(
        memberId: Long,
        sessionId: UUID,
        endpoint: String,
        p256dh: String,
        auth: String,
    ) {
        if (!settings.enabled) throw BusinessException(ErrorCode.INVALID_REQUEST)
        PushValidation.endpoint(endpoint)
        PushValidation.keys(p256dh, auth)
        members.lockForPushSubscription(memberId)
        if (sessionId !in members.activeSessionIds(memberId, listOf(sessionId))) {
            throw BusinessException(ErrorCode.UNAUTHORIZED)
        }
        repository.save(memberId, sessionId, endpoint, p256dh, auth)
    }

    @Transactional
    fun unsubscribe(
        memberId: Long,
        sessionId: UUID,
    ) {
        members.lockForPushSubscription(memberId)
        repository.deleteSession(memberId, sessionId)
    }
}
