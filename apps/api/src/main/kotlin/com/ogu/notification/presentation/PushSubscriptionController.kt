package com.ogu.notification.presentation

import com.ogu.member.AuthenticatedMember
import com.ogu.notification.push.PushState
import com.ogu.notification.push.PushSubscriptionService
import com.ogu.shared.response.ApiResponse
import io.swagger.v3.oas.annotations.Operation
import io.swagger.v3.oas.annotations.security.SecurityRequirement
import io.swagger.v3.oas.annotations.tags.Tag
import jakarta.servlet.http.HttpServletResponse
import jakarta.validation.Valid
import jakarta.validation.constraints.NotBlank
import jakarta.validation.constraints.Size
import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PutMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.ResponseStatus
import org.springframework.web.bind.annotation.RestController
import io.swagger.v3.oas.annotations.responses.ApiResponse as DocResponse

@Tag(name = "notification")
@RestController
@SecurityRequirement(name = "bearer")
class PushSubscriptionController(
    private val subscriptions: PushSubscriptionService,
) {
    @Operation(
        operationId = "getPushSettings",
        summary = "현재 로그인 기기의 Web Push 설정",
        responses = [
            DocResponse(responseCode = "200", description = "푸시 설정"),
            DocResponse(responseCode = "401", description = "인증 없음 또는 세션 만료"),
            DocResponse(responseCode = "403", description = "온보딩 전"),
        ],
    )
    @GetMapping("/api/v1/notifications/push")
    fun state(
        member: AuthenticatedMember,
        response: HttpServletResponse,
    ): ApiResponse<PushState> {
        response.setHeader("Cache-Control", "no-store")
        return ApiResponse.success(subscriptions.state(member.memberId, member.sessionId))
    }

    @Operation(
        operationId = "subscribePush",
        summary = "현재 로그인 기기의 Web Push 구독 등록",
        responses = [
            DocResponse(responseCode = "204", description = "등록됨"),
            DocResponse(responseCode = "400", description = "잘못된 구독 또는 푸시 설정 없음"),
            DocResponse(responseCode = "401", description = "인증 없음 또는 세션 만료"),
            DocResponse(responseCode = "403", description = "온보딩 전"),
            DocResponse(responseCode = "503", description = "읽기 전용 점검 중"),
        ],
    )
    @PutMapping("/api/v1/notifications/push")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    fun subscribe(
        member: AuthenticatedMember,
        @Valid @RequestBody body: PushSubscriptionRequest,
    ) {
        subscriptions.subscribe(member.memberId, member.sessionId, body.endpoint, body.keys.p256dh, body.keys.auth)
    }

    @Operation(
        operationId = "unsubscribePush",
        summary = "현재 로그인 기기의 Web Push 구독 해제",
        responses = [
            DocResponse(responseCode = "204", description = "해제됨"),
            DocResponse(responseCode = "401", description = "인증 없음 또는 세션 만료"),
            DocResponse(responseCode = "403", description = "온보딩 전"),
            DocResponse(responseCode = "503", description = "읽기 전용 점검 중"),
        ],
    )
    @DeleteMapping("/api/v1/notifications/push")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    fun unsubscribe(member: AuthenticatedMember) {
        subscriptions.unsubscribe(member.memberId, member.sessionId)
    }
}

class PushSubscriptionRequest(
    @field:NotBlank @field:Size(max = 2048) val endpoint: String,
    @field:Valid val keys: PushKeys,
)

class PushKeys(
    @field:NotBlank @field:Size(max = 128) val p256dh: String,
    @field:NotBlank @field:Size(max = 128) val auth: String,
)
