package com.ogu.notification.push

import org.springframework.jdbc.core.RowMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.stereotype.Repository
import java.security.MessageDigest
import java.util.UUID

/** Keys and endpoints are intentionally absent from toString(). */
class PushSubscription(
    val hash: String,
    val memberId: Long,
    val sessionId: UUID,
    val endpoint: String,
    val p256dh: String,
    val auth: String,
)

@Repository
class PushSubscriptionRepository(
    private val jdbc: JdbcClient,
) {
    fun forMember(memberId: Long): List<PushSubscription> =
        jdbc
            .sql(
                "select * from push_subscription where member_id = :memberId order by created_at, endpoint_hash",
            ).param("memberId", memberId)
            .query(MAPPER)
            .list()

    fun forSession(
        memberId: Long,
        sessionId: UUID,
    ): PushSubscription? =
        jdbc
            .sql(
                "select * from push_subscription where member_id = :memberId and session_id = :sessionId",
            ).param("memberId", memberId)
            .param("sessionId", sessionId)
            .query(MAPPER)
            .optional()
            .orElse(null)

    fun deleteSession(
        memberId: Long,
        sessionId: UUID,
    ) {
        jdbc
            .sql("delete from push_subscription where member_id = :memberId and session_id = :sessionId")
            .param("memberId", memberId)
            .param("sessionId", sessionId)
            .update()
    }

    /** Conditional delete protects an endpoint that was rebound while a send was in flight. */
    fun delete(subscription: PushSubscription) {
        jdbc
            .sql("delete from push_subscription where endpoint_hash = :hash and session_id = :sessionId")
            .param("hash", subscription.hash)
            .param("sessionId", subscription.sessionId)
            .update()
    }

    fun save(
        memberId: Long,
        sessionId: UUID,
        endpoint: String,
        p256dh: String,
        auth: String,
    ) {
        val hash =
            MessageDigest
                .getInstance("SHA-256")
                .digest(endpoint.toByteArray())
                .joinToString("") { "%02x".format(it) }
        // Member facade holds the member row lock for this transaction, including the cap below.
        jdbc
            .sql("delete from push_subscription where session_id = :sessionId and endpoint_hash <> :hash")
            .param("sessionId", sessionId)
            .param("hash", hash)
            .update()
        jdbc
            .sql(
                """
                insert into push_subscription(endpoint_hash, member_id, session_id, endpoint, p256dh, auth)
                values (:hash, :memberId, :sessionId, :endpoint, :p256dh, :auth)
                on conflict (endpoint_hash) do update set member_id = excluded.member_id,
                  session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth,
                  created_at = case when push_subscription.member_id = excluded.member_id
                    and push_subscription.session_id = excluded.session_id
                    then push_subscription.created_at else now() end,
                  updated_at = now()
                """.trimIndent(),
            ).param("hash", hash)
            .param("memberId", memberId)
            .param("sessionId", sessionId)
            .param("endpoint", endpoint)
            .param("p256dh", p256dh)
            .param("auth", auth)
            .update()
        jdbc
            .sql(
                """
                delete from push_subscription where endpoint_hash in (
                  select endpoint_hash from push_subscription where member_id = :memberId
                  order by created_at desc, endpoint_hash desc offset 10
                )
                """.trimIndent(),
            ).param("memberId", memberId)
            .update()
    }

    private companion object {
        val MAPPER =
            RowMapper { rs, _ ->
                PushSubscription(
                    rs.getString("endpoint_hash"),
                    rs.getLong("member_id"),
                    rs.getObject("session_id", UUID::class.java),
                    rs.getString("endpoint"),
                    rs.getString("p256dh"),
                    rs.getString("auth"),
                )
            }
    }
}
