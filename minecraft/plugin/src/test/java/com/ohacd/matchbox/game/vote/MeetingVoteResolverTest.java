package com.ohacd.matchbox.game.vote;

import org.junit.jupiter.api.Test;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

class MeetingVoteResolverTest {
    private final UUID a = UUID.randomUUID();
    private final UUID b = UUID.randomUUID();
    private final UUID c = UUID.randomUUID();
    private final UUID d = UUID.randomUUID();
    private final UUID e = UUID.randomUUID();
    private final Set<UUID> fiveAlive = Set.of(a, b, c, d, e);

    private static Map<UUID, UUID> votes(Object... pairs) {
        Map<UUID, UUID> m = new HashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            m.put((UUID) pairs[i], (UUID) pairs[i + 1]);
        }
        return m;
    }

    @Test
    void mostVotesIsEjected() {
        var r = MeetingVoteResolver.resolve(fiveAlive, votes(a, c, b, c, d, c, c, a, e, VoteManager.SKIP));
        assertThat(r.ejected()).isEqualTo(c);
        assertThat(r.skipVotes()).isEqualTo(1);
        assertThat(r.playerVotes()).containsEntry(c, 3).containsEntry(a, 1);
    }

    @Test
    void tieForTopEjectsNobody() {
        var r = MeetingVoteResolver.resolve(fiveAlive, votes(a, c, b, c, c, a, d, a, e, VoteManager.SKIP));
        assertThat(r.hasEjection()).isFalse();
        assertThat(r.tie()).isTrue();
    }

    @Test
    void skipLevelWithTopEjectsNobody() {
        var r = MeetingVoteResolver.resolve(fiveAlive, votes(a, c, b, c, d, VoteManager.SKIP, e, VoteManager.SKIP));
        // c: 2, skip: 2 explicit + 1 non-voter (c) = 3
        assertThat(r.hasEjection()).isFalse();
        assertThat(r.skipVotes()).isEqualTo(3);
        assertThat(r.tie()).isFalse();
    }

    @Test
    void nonVotersCountAsSkip() {
        // Only two of five vote, both for c: c 2 vs skip 3.
        var r = MeetingVoteResolver.resolve(fiveAlive, votes(a, c, b, c));
        assertThat(r.hasEjection()).isFalse();
        assertThat(r.skipVotes()).isEqualTo(3);
    }

    @Test
    void noVotesAtAllEjectsNobody() {
        var r = MeetingVoteResolver.resolve(fiveAlive, Map.of());
        assertThat(r.hasEjection()).isFalse();
        assertThat(r.skipVotes()).isEqualTo(5);
    }

    @Test
    void votesFromDeadPlayersAreIgnored() {
        Set<UUID> threeAlive = Set.of(a, b, c);
        // d and e left/died after voting for a; they must not count.
        var r = MeetingVoteResolver.resolve(threeAlive, votes(b, c, a, c, d, a, e, a));
        assertThat(r.ejected()).isEqualTo(c);
        assertThat(r.playerVotes()).doesNotContainKey(a);
    }

    @Test
    void voteForPlayerWhoIsNoLongerAliveCountsAsSkip() {
        Set<UUID> threeAlive = Set.of(a, b, c);
        var r = MeetingVoteResolver.resolve(threeAlive, votes(a, d, b, d, c, a));
        // a: 1, skip: 2 (two votes for dead d)
        assertThat(r.hasEjection()).isFalse();
        assertThat(r.skipVotes()).isEqualTo(2);
    }

    @Test
    void finalThreeMajorityEjects() {
        Set<UUID> threeAlive = Set.of(a, b, c);
        var r = MeetingVoteResolver.resolve(threeAlive, votes(a, c, b, c, c, a));
        assertThat(r.ejected()).isEqualTo(c);
    }
}
