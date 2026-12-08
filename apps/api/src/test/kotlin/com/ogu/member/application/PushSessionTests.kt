package com.ogu.member.application

import com.ogu.TestcontainersConfiguration
import com.ogu.member.MemberApi
import com.ogu.member.domain.AuthSession
import com.ogu.member.domain.AuthSessionRepository
import com.ogu.member.domain.SessionRevokeReason
import com.ogu.support.MemberFixture
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.annotation.Import
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.setup.DefaultMockMvcBuilder
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import org.springframework.web.context.WebApplicationContext
import java.time.Clock
import java.time.Duration
import java.util.UUID

@SpringBootTest
@Import(TestcontainersConfiguration::class)
class PushSessionTests {
    @Autowired lateinit var context: WebApplicationContext

    @Autowired lateinit var sessions: AuthSessionRepository

    @Autowired lateinit var members: MemberApi

    @Autowired lateinit var clock: Clock

    @Test
    fun `only live sessions owned by the receiving member may receive push`() {
        val mvc: MockMvc =
            MockMvcBuilders
                .webAppContextSetup(context)
                .apply<DefaultMockMvcBuilder>(springSecurity())
                .build()
        val receiver = MemberFixture(mvc).onboarded()
        val other = MemberFixture(mvc).onboarded()
        val now = clock.instant()

        fun session(
            memberId: Long,
            expired: Boolean = false,
            revoked: Boolean = false,
        ): AuthSession {
            val created =
                AuthSession.start(
                    memberId,
                    UUID.randomUUID().toString(),
                    if (expired) now.minus(Duration.ofDays(3)) else now,
                    Duration.ofDays(1),
                    Duration.ofDays(1),
                )
            if (revoked) created.revoke(SessionRevokeReason.LOGOUT, now)
            return sessions.saveAndFlush(created)
        }
        val active = session(receiver.id)
        val expired = session(receiver.id, expired = true)
        val revoked = session(receiver.id, revoked = true)
        val somebodyElse = session(other.id)
        val ids = listOf(active.id, expired.id, revoked.id, somebodyElse.id, UUID.randomUUID())
        assertThat(members.activeSessionIds(receiver.id, ids)).containsExactly(active.id)
        assertThat(members.activeSessionIds(receiver.id, emptyList())).isEmpty()
    }
}
