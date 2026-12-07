package com.ogu.member

import java.util.UUID

/**
 * 회원 모듈이 다른 모듈에 노출하는 파사드. 다른 모듈은 이 인터페이스를 거쳐서만 회원 정보를 읽는다.
 */
interface MemberApi {
    fun getMember(memberId: Long): MemberInfo

    /** 여러 회원을 쿼리 한 번으로 읽는다. 없는 ID는 결과에서 빠진다. */
    fun getMembers(ids: Collection<Long>): Map<Long, MemberInfo>

    /**
     * 운영자인가(005 research R10). 요청마다 DB에서 읽는다. 토큰에 역할을 넣지 않으므로 권한을 거두면 바로 반영된다.
     * 없는 회원이면 false다.
     */
    fun isOperator(memberId: Long): Boolean

    /**
     * 탈퇴한 회원인가(013 research R5). 엔티티가 아니라 값 하나를 읽는다. 같은 트랜잭션에서 앞서 읽은 회원이 있어도
     * 그 뒤에 커밋된 탈퇴가 보인다. 글과 댓글을 저장한 직후에 물어, 탈퇴와 겹쳐 들어온 것을 되돌리는 데 쓴다.
     * 없는 회원이면 false다.
     */
    fun isWithdrawn(memberId: Long): Boolean

    /** Push delivery checks current session ownership, expiry and revocation through this facade. */
    fun activeSessionIds(
        memberId: Long,
        sessionIds: Collection<UUID>,
    ): Set<UUID>

    /** Serializes this member's push subscription changes in the caller's write transaction. */
    fun lockForPushSubscription(memberId: Long)

    /** 실시간 알림 스트림용 일회용 연결 표를 발급한다(004 research R3). 30초 안에 한 번만 쓸 수 있다. */
    fun issueStreamTicket(
        memberId: Long,
        sessionId: UUID,
    ): StreamTicket

    /** 연결 표를 소비한다. 성공하면 회원 ID, 없거나 이미 썼거나 만료됐거나 발급한 세션이 끝났으면 null이다. */
    fun consumeStreamTicket(ticket: String): Long?
}
