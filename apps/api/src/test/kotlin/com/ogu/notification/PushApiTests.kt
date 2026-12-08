package com.ogu.notification

import com.ogu.TestcontainersConfiguration
import com.ogu.support.MemberFixture
import com.ogu.support.bearer
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.annotation.Import
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.DefaultMockMvcBuilder
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import org.springframework.web.context.WebApplicationContext

@SpringBootTest
@Import(TestcontainersConfiguration::class)
class PushApiTests {
    @Autowired
    lateinit var context: WebApplicationContext

    private lateinit var mvc: MockMvc

    @BeforeEach
    fun setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context).apply<DefaultMockMvcBuilder>(springSecurity()).build()
    }

    @Test
    fun `PUSH-02 설정이 없으면 푸시만 꺼진 채로 기동한다`() {
        val member = MemberFixture(mvc).onboarded()
        mvc
            .perform(get("/api/v1/notifications/push").bearer(member.accessToken))
            .andExpect(status().isOk)
            .andExpect(header().string("Cache-Control", "no-store"))
            .andExpect(jsonPath("$.data.enabled").value(false))
            .andExpect(jsonPath("$.data.publicKey").isEmpty)
            .andExpect(jsonPath("$.data.subscribed").value(false))
            .andExpect(jsonPath("$.data.endpoint").isEmpty)
    }

    @Test
    fun `PUSH-03 인증이 없으면 기기 상태를 읽지 못한다`() {
        mvc.perform(get("/api/v1/notifications/push")).andExpect(status().isUnauthorized)
    }

    @Test
    fun `PUSH-03 온보딩 전에 기기 알림 설정을 사용하지 못한다`() {
        val member = MemberFixture(mvc).signedUp()
        mvc
            .perform(get("/api/v1/notifications/push").bearer(member.accessToken))
            .andExpect(status().isForbidden)
    }

    @Test
    fun `PUSH-03 설정이 꺼져 있어도 현재 기기의 연결 해제는 멱등이다`() {
        val member = MemberFixture(mvc).onboarded()
        repeat(2) {
            mvc
                .perform(delete("/api/v1/notifications/push").bearer(member.accessToken))
                .andExpect(status().isNoContent)
        }
    }
}
