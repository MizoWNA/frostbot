package com.ohacd.matchbox.game.vote;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Meeting vote rules, kept free of Bukkit so they can be unit tested.
 *
 * <ul>
 *   <li>Only votes cast by living players count.</li>
 *   <li>A vote for {@link VoteManager#SKIP}, or for a player who is no longer alive, counts as Skip.</li>
 *   <li>Living players who didn't vote count as Skip.</li>
 *   <li>The single player with the most votes is ejected, but only with strictly more votes than Skip.</li>
 *   <li>A tie for the top, or Skip level with or above the top player, ejects nobody.</li>
 * </ul>
 */
public final class MeetingVoteResolver {

    private MeetingVoteResolver() {
    }

    /** Outcome of a meeting vote. */
    public record Result(UUID ejected, Map<UUID, Integer> playerVotes, int skipVotes, boolean tie) {
        public boolean hasEjection() {
            return ejected != null;
        }
    }

    /**
     * @param alive living players at the end of the meeting
     * @param votes voter -> target ({@link VoteManager#SKIP} for skip)
     */
    public static Result resolve(Set<UUID> alive, Map<UUID, UUID> votes) {
        Map<UUID, Integer> counts = new HashMap<>();
        int skipVotes = 0;
        int castByAlive = 0;
        for (Map.Entry<UUID, UUID> vote : votes.entrySet()) {
            if (!alive.contains(vote.getKey())) continue;
            castByAlive++;
            UUID target = vote.getValue();
            if (target == null || VoteManager.SKIP.equals(target) || !alive.contains(target)) {
                skipVotes++;
            } else {
                counts.merge(target, 1, Integer::sum);
            }
        }
        skipVotes += Math.max(0, alive.size() - castByAlive);

        UUID top = null;
        int topVotes = 0;
        boolean tie = false;
        for (Map.Entry<UUID, Integer> entry : counts.entrySet()) {
            if (entry.getValue() > topVotes) {
                top = entry.getKey();
                topVotes = entry.getValue();
                tie = false;
            } else if (entry.getValue() == topVotes) {
                tie = true;
            }
        }

        boolean eject = top != null && !tie && topVotes > skipVotes;
        return new Result(eject ? top : null, Collections.unmodifiableMap(counts), skipVotes, tie && topVotes > skipVotes);
    }
}
