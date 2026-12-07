package com.ogu.notification.push

import com.ogu.TestcontainersConfiguration
import com.ogu.member.MemberApi
import com.ogu.notification.NotificationSignalRecorder
import com.ogu.notification.application.NotificationDraft
import com.ogu.notification.application.NotificationWriter
import com.ogu.support.MemberFixture
import com.ogu.support.TestMember
import com.ogu.support.bearer
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.awaitility.Awaitility.await
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.context.annotation.Primary
import org.springframework.http.MediaType
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.DefaultMockMvcBuilder
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import org.springframework.transaction.support.TransactionTemplate
import org.springframework.web.context.WebApplicationContext
import tools.jackson.databind.json.JsonMapper
import java.time.Duration
import java.time.LocalDate
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

@SpringBootTest
@Import(TestcontainersConfiguration::class, PushDeliveryTests.TransportConfig::class)
class PushDeliveryTests {
    @Autowired lateinit var context: WebApplicationContext

    @Autowired lateinit var jdbc: JdbcTemplate

    @Autowired lateinit var writer: NotificationWriter

    @Autowired lateinit var tx: TransactionTemplate

    @Autowired lateinit var members: MemberApi

    @Autowired lateinit var subscriptions: PushSubscriptionService

    @Autowired lateinit var transport: RecordingPushTransport

    @Autowired lateinit var signals: NotificationSignalRecorder
    private lateinit var mvc: MockMvc
    private val mapper = JsonMapper.builder().build()

    @BeforeEach
    fun setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context).apply<DefaultMockMvcBuilder>(springSecurity()).build()
    }

    @Test
    fun `PUSH-03 등록은 멱등이며 새 계정에 연결하고 현재 세션만 삭제한다`() {
        val first = MemberFixture(mvc).onboarded()
        val second = MemberFixture(mvc).onboarded()
        val endpoint = endpoint()
        subscribe(first, endpoint)
        subscribe(first, endpoint)
        state(first).andExpect(jsonPath("$.data.endpoint").value(endpoint))
        state(second).andExpect(jsonPath("$.data.subscribed").value(false))
        subscribe(second, endpoint)
        state(first).andExpect(jsonPath("$.data.subscribed").value(false))
        state(second).andExpect(jsonPath("$.data.endpoint").value(endpoint))
        mvc.perform(delete(PATH).bearer(first.accessToken)).andExpect(status().isNoContent)
        state(second).andExpect(jsonPath("$.data.subscribed").value(true))
        mvc.perform(delete(PATH).bearer(second.accessToken)).andExpect(status().isNoContent)
        state(second).andExpect(jsonPath("$.data.subscribed").value(false))
    }

    @Test
    fun `PUSH-04 인증된 요청도 잘못된 주소와 키는 거절한다`() {
        val member = MemberFixture(mvc).onboarded()
        mvc
            .perform(
                put(PATH)
                    .bearer(member.accessToken)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body("https://localhost/token")),
            ).andExpect(status().isBadRequest)
        mvc
            .perform(
                put(PATH)
                    .bearer(member.accessToken)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"endpoint":"${endpoint()}","keys":{"p256dh":"invalid","auth":"invalid"}}"""),
            ).andExpect(status().isBadRequest)
    }

    @Test
    fun `PUSH-03 열 개를 넘으면 오래된 구독을 교체하고 남의 세션은 등록하지 못한다`() {
        val member = MemberFixture(mvc).onboarded()
        val other = MemberFixture(mvc).onboarded()
        subscribe(member, endpoint())
        repeat(10) {
            val session = addSession(member)
            subscriptions.subscribe(member.id, session, endpoint(), PushTestKeys.publicKey, PushTestKeys.auth)
        }
        assertThat(subscriptionCount(member)).isEqualTo(10)
        state(member).andExpect(jsonPath("$.data.subscribed").value(false))
        assertThatThrownBy {
            subscriptions.subscribe(member.id, sessionId(other), endpoint(), PushTestKeys.publicKey, PushTestKeys.auth)
        }.isInstanceOf(com.ogu.shared.error.BusinessException::class.java)
    }

    @Test
    fun `PUSH-05 회원 파사드는 소유 만료 취소를 검사하고 끝난 세션 구독은 지운다`() {
        val member = MemberFixture(mvc).onboarded()
        val expired = MemberFixture(mvc).onboarded()
        val revoked = MemberFixture(mvc).onboarded()
        listOf(member, expired, revoked).forEach { subscribe(it, endpoint()) }
        jdbc.update("update auth_session set expires_at = now() - interval '1 second' where id = ?", sessionId(expired))
        jdbc.update(
            "update auth_session set revoked_at = now(), revoke_reason = 'LOGOUT' where id = ?",
            sessionId(revoked),
        )
        val ids = listOf(sessionId(member), sessionId(expired), sessionId(revoked), UUID.randomUUID())
        assertThat(members.activeSessionIds(member.id, ids)).containsExactly(sessionId(member))
        assertThat(members.activeSessionIds(expired.id, ids)).isEmpty()
        assertThat(members.activeSessionIds(revoked.id, ids)).isEmpty()
        listOf(expired, revoked).forEach { user ->
            tx.executeWithoutResult { writer.writeAll(listOf(NotificationDraft.weeklyReport(user.id, WEEK))) }
            await().atMost(WAIT).untilAsserted { assertThat(subscriptionCount(user)).isZero() }
        }
    }

    @Test
    fun `PUSH-05 롤백은 보내지 않고 커밋된 알림만 공개 문구로 보낸다`() {
        val member = MemberFixture(mvc).onboarded()
        val endpoint = endpoint()
        subscribe(member, endpoint)
        val draft = NotificationDraft.weeklyReport(member.id, WEEK)
        tx.executeWithoutResult {
            writer.writeAll(listOf(draft))
            it.setRollbackOnly()
        }
        tx.executeWithoutResult { writer.writeAll(listOf(draft)) }
        tx.executeWithoutResult { writer.writeAll(listOf(draft)) }
        await().atMost(WAIT).untilAsserted {
            assertThat(transport.sent.filter { it.first == endpoint }).hasSize(1)
            assertThat(signals.newFor(member.id)).hasSize(1)
        }
        val payload = mapper.readTree(transport.sent.single { it.first == endpoint }.second)
        assertThat(payload.get("title").asString()).isEqualTo("오구오구")
        assertThat(payload.get("body").asString()).isEqualTo("새 알림이 도착했어요")
        assertThat(payload.get("url").asString()).isEqualTo("/report/2026-12-07")
        assertThat(payload.get("tag").asString()).startsWith("ogu-notification-")
        assertThat(payload.size()).isEqualTo(4)
    }

    @Test
    fun `PUSH-05 실패 기기 다음에도 발송하고 404와 410은 정리한다`() {
        val member = MemberFixture(mvc).onboarded()
        val fail = endpoint()
        subscribe(member, fail)
        transport.statuses[fail] = -1
        val endpoints = (1..3).map { endpoint() }
        endpoints.forEach { endpoint ->
            subscriptions.subscribe(member.id, addSession(member), endpoint, PushTestKeys.publicKey, PushTestKeys.auth)
        }
        transport.statuses[endpoints[0]] = 404
        transport.statuses[endpoints[1]] = 410
        tx.executeWithoutResult { writer.writeAll(listOf(NotificationDraft.raidDefeated(member.id, 123))) }
        await().atMost(WAIT).untilAsserted {
            assertThat(transport.sent.map { it.first }).containsAll(endpoints + fail)
            assertThat(subscriptionCount(member)).isEqualTo(2)
            assertThat(signals.newFor(member.id)).hasSize(1)
        }
    }

    private fun subscriptionCount(member: TestMember): Int =
        jdbc.queryForObject("select count(*) from push_subscription where member_id = ?", Int::class.java, member.id)!!

    private fun addSession(member: TestMember): UUID {
        val session = UUID.randomUUID()
        jdbc.update(
            """insert into auth_session(id, member_id, refresh_token_hash, created_at, expires_at,
            absolute_expires_at) values (?, ?, ?, now(), now() + interval '1 day', now() + interval '1 day')""",
            session,
            member.id,
            UUID
                .randomUUID()
                .toString()
                .replace("-", "")
                .repeat(2),
        )
        return session
    }

    private fun sessionId(member: TestMember): UUID {
        val payload = Base64.getUrlDecoder().decode(member.accessToken.split('.')[1])
        return UUID.fromString(mapper.readTree(payload).get("sid").asString())
    }

    private fun endpoint(): String = "https://fcm.googleapis.com/fcm/send/${UUID.randomUUID()}"

    private fun body(endpoint: String): String =
        mapper.writeValueAsString(
            mapOf(
                "endpoint" to endpoint,
                "keys" to mapOf("p256dh" to PushTestKeys.publicKey, "auth" to PushTestKeys.auth),
            ),
        )

    private fun subscribe(
        member: TestMember,
        endpoint: String,
    ) {
        mvc
            .perform(
                put(PATH).bearer(member.accessToken).contentType(MediaType.APPLICATION_JSON).content(body(endpoint)),
            ).andExpect(status().isNoContent)
    }

    private fun state(member: TestMember) = mvc.perform(get(PATH).bearer(member.accessToken)).andExpect(status().isOk)

    @TestConfiguration(proxyBeanMethods = false)
    class TransportConfig {
        @Bean @Primary
        fun recordingPushTransport() = RecordingPushTransport()
    }

    companion object {
        private const val PATH = "/api/v1/notifications/push"
        private val WEEK = LocalDate.of(2026, 12, 7)
        private val WAIT = Duration.ofSeconds(15)

        @JvmStatic @DynamicPropertySource
        fun properties(registry: DynamicPropertyRegistry) {
            registry.add("ogu.push.enabled") { true }
            registry.add("ogu.push.public-key") { PushTestKeys.publicKey }
            registry.add("ogu.push.private-key") { PushTestKeys.privateKey }
            registry.add("ogu.push.subject") { "https://new.5959.site" }
        }
    }
}

class RecordingPushTransport : PushTransport {
    val sent = CopyOnWriteArrayList<Pair<String, String>>()
    val statuses = ConcurrentHashMap<String, Int>()

    override fun send(
        subscription: PushSubscription,
        payload: ByteArray,
    ): Int {
        sent += subscription.endpoint to payload.toString(Charsets.UTF_8)
        check(statuses[subscription.endpoint] != -1) { "Simulated transport failure" }
        return statuses[subscription.endpoint] ?: 201
    }
}
