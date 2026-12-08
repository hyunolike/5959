package com.ogu.notification.push

import jakarta.annotation.PostConstruct
import nl.martijndwars.webpush.Utils
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Component
import java.net.URI
import java.security.Security

@Component
class PushSettings(
    @Value("\${ogu.push.enabled:false}") val enabled: Boolean,
    @Value("\${ogu.push.public-key:}") val publicKey: String,
    @Value("\${ogu.push.private-key:}") private val privateKey: String,
    @Value("\${ogu.push.subject:}") val subject: String,
) {
    @PostConstruct
    fun validate() {
        if (!enabled) return
        Security.addProvider(BouncyCastleProvider())
        val valid =
            runCatching {
                PushValidation.publicKey(publicKey)
                val scalar = java.math.BigInteger(1, PushValidation.decode(privateKey, 32))
                val curve =
                    org.bouncycastle.jce.ECNamedCurveTable
                        .getParameterSpec("secp256r1")
                require(scalar.signum() > 0 && scalar < curve.n)
                val uri = URI(subject)
                require(
                    (uri.scheme == "https" && !uri.host.isNullOrBlank()) ||
                        (uri.scheme == "mailto" && uri.schemeSpecificPart.contains('@')),
                )
                Utils.verifyKeyPair(Utils.loadPrivateKey(privateKey), Utils.loadPublicKey(publicKey))
            }.getOrDefault(false)
        require(valid) { "Enabled Web Push requires valid matching VAPID keys and a contact subject" }
    }

    internal fun encryption(): EncryptedPushRequest = EncryptedPushRequest(this, privateKey)
}
