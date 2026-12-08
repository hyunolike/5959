package com.ogu.notification.push

import com.ogu.shared.error.BusinessException
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import java.security.KeyPairGenerator
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.Base64

class PushValidationTest {
    @Test
    fun `PUSH-04 알려진 푸시 서비스의 HTTPS 주소만 허용한다`() {
        listOf(
            "https://fcm.googleapis.com/fcm/send/token",
            "https://updates.push.services.mozilla.com/wpush/v2/token",
            "https://web.push.apple.com/token",
            "https://a.push.apple.com/token",
            "https://a.notify.windows.com/token",
        ).forEach { PushValidation.endpoint(it) }
        listOf(
            "http://fcm.googleapis.com/token",
            "https://localhost/token",
            "https://127.0.0.1/token",
            "https://fcm.googleapis.com.evil.test/token",
            "https://evilpush.apple.com/token",
            "https://notify.windows.com/token",
            "https://fcm.googleapis.com:443/token",
            "https://fcm.googleapis.com:/token",
            "https://user@fcm.googleapis.com/token",
            "https://fcm.googleapis.com/token#fragment",
            "https://fcm.googleapis.com/" + "a".repeat(2048),
        ).forEach { endpoint ->
            assertThatThrownBy { PushValidation.endpoint(endpoint) }.isInstanceOf(BusinessException::class.java)
        }
    }

    @Test
    fun `PUSH-04 키 길이와 실제 P256 곡선점을 확인한다`() {
        PushValidation.keys(PushTestKeys.publicKey, PushTestKeys.auth)
        listOf("", "!", encode(ByteArray(64)), encode(ByteArray(65) { if (it == 0) 4 else 0 })).forEach {
            assertThatThrownBy { PushValidation.keys(it, PushTestKeys.auth) }
                .isInstanceOf(BusinessException::class.java)
        }
        listOf("", "!", encode(ByteArray(15)), encode(ByteArray(17))).forEach {
            assertThatThrownBy { PushValidation.keys(PushTestKeys.publicKey, it) }
                .isInstanceOf(BusinessException::class.java)
        }
    }

    @Test
    fun `PUSH-02 활성화할 때 필수 값과 키 쌍을 시작 전에 검증한다`() {
        PushSettings(false, "", "", "").validate()
        assertThatThrownBy { PushSettings(true, "", "", "").validate() }
            .isInstanceOf(IllegalArgumentException::class.java)
        PushSettings(true, PushTestKeys.publicKey, PushTestKeys.privateKey, "https://new.5959.site").validate()
        assertThatThrownBy {
            PushSettings(true, PushTestKeys.publicKey, encode(ByteArray(32) { 1 }), "https://new.5959.site").validate()
        }.isInstanceOf(IllegalArgumentException::class.java)
    }

    @Test
    fun `PUSH-05 요청은 AES128GCM TTL 한 시간과 VAPID 인증을 포함한다`() {
        val settings = PushSettings(true, PushTestKeys.publicKey, PushTestKeys.privateKey, "https://new.5959.site")
        settings.validate()
        val request =
            settings.encryption().prepare(
                PushSubscription(
                    "hash",
                    1,
                    java.util.UUID.randomUUID(),
                    "https://fcm.googleapis.com/fcm/send/token",
                    PushTestKeys.publicKey,
                    PushTestKeys.auth,
                ),
                "{\"title\":\"오구오구\"}".toByteArray(),
            )
        assertThat(request.headers["Content-Encoding"]).isEqualTo("aes128gcm")
        assertThat(request.headers["TTL"]).isEqualTo("3600")
        assertThat(request.headers["Authorization"]).startsWith("vapid t=")
        assertThat(request.body).isNotEmpty()
        assertThat(request.body).isNotEqualTo("{\"title\":\"오구오구\"}".toByteArray())
    }
}

internal fun encode(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

internal object PushTestKeys {
    private val pair =
        KeyPairGenerator
            .getInstance("EC")
            .apply { initialize(ECGenParameterSpec("secp256r1")) }
            .generateKeyPair()
    private val public = pair.public as ECPublicKey

    private fun unsigned(bytes: ByteArray): ByteArray =
        bytes.takeLast(32).toByteArray().let {
            ByteArray(32 - it.size) + it
        }

    val publicKey: String =
        encode(
            byteArrayOf(4) + unsigned(public.w.affineX.toByteArray()) + unsigned(public.w.affineY.toByteArray()),
        )
    val privateKey: String = encode(unsigned((pair.private as java.security.interfaces.ECPrivateKey).s.toByteArray()))
    val auth: String = encode(ByteArray(16) { 7 })
}
