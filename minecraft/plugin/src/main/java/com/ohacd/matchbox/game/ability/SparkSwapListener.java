package com.ohacd.matchbox.game.ability;

import com.ohacd.matchbox.game.GameSessionQuery;
import com.ohacd.matchbox.game.SessionGameContext;
import com.ohacd.matchbox.game.state.GameState;
import com.ohacd.matchbox.game.utils.GamePhase;
import com.ohacd.matchbox.game.utils.Role;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.plugin.Plugin;
import org.bukkit.util.Vector;

import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.IntSupplier;

/**
 * Spark Swap, bound to the swap-hand key (F by default; the original used G,
 * which a vanilla client can't send to a server).
 *
 * The hand swap itself is cancelled for every player in an active game, in every
 * phase, so pressing F never moves an item to the off hand. Nobody can tell the
 * Spark apart by a flipped hand, and pressing F as an innocent does nothing.
 *
 * The swap teleports the Spark and a random other living player into each
 * other's positions in the same tick, hiding both from viewers for one tick so
 * clients don't interpolate the movement. Cooldown is per Spark and resets at the
 * start of every round, so the first swap of a round is always available.
 */
public class SparkSwapListener implements Listener {
    private final Plugin plugin;
    private final GameSessionQuery sessions;
    private final IntSupplier cooldownSeconds;
    private final Random random = new Random();

    public SparkSwapListener(Plugin plugin, GameSessionQuery sessions, IntSupplier cooldownSeconds) {
        this.plugin = plugin;
        this.sessions = sessions;
        this.cooldownSeconds = cooldownSeconds;
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onSwapHands(PlayerSwapHandItemsEvent event) {
        Player player = event.getPlayer();
        SessionGameContext context = sessions.getContextForPlayer(player.getUniqueId());
        if (context == null || !context.getGameState().isGameActive()) return;

        // No visible off-hand changes for anyone during a game.
        event.setCancelled(true);

        GameState gameState = context.getGameState();
        UUID sparkId = player.getUniqueId();
        if (!context.getPhaseManager().isPhase(GamePhase.SWIPE)) return;
        if (gameState.getRole(sparkId) != Role.SPARK) return;
        if (!gameState.isAlive(sparkId)) return;

        long now = System.currentTimeMillis();
        long allowedAt = gameState.getNextSwapAllowedAt(sparkId);
        if (now < allowedAt) {
            long secs = (allowedAt - now + 999) / 1000;
            player.sendMessage("§8Swap ready in " + secs + "s.");
            return;
        }

        Player target = pickRandomTarget(context, sparkId);
        if (target == null) return;

        gameState.setNextSwapAllowedAt(sparkId, now + cooldownSeconds.getAsInt() * 1000L);
        attemptSwap(player, target, context);
    }

    private void attemptSwap(Player spark, Player target, SessionGameContext context) {
        Location sparkLoc = spark.getLocation().clone();
        Location targetLoc = target.getLocation().clone();
        Vector sparkVelocity = spark.getVelocity().clone();
        Vector targetVelocity = target.getVelocity().clone();

        CompletableFuture<Void> sparkChunk = ensureChunkLoaded(sparkLoc);
        CompletableFuture<Void> targetChunk = ensureChunkLoaded(targetLoc);

        CompletableFuture.allOf(sparkChunk, targetChunk).whenComplete((ignored, throwable) ->
            Bukkit.getScheduler().runTask(plugin, () -> performSwap(spark, target, sparkLoc, targetLoc, sparkVelocity, targetVelocity, context))
        );
    }

    private Player pickRandomTarget(SessionGameContext context, UUID sparkId) {
        List<Player> candidates = new ArrayList<>();
        for (UUID uuid : context.getGameState().getAlivePlayerIds()) {
            if (uuid == null || uuid.equals(sparkId)) continue;
            Player candidate = Bukkit.getPlayer(uuid);
            if (candidate != null && candidate.isOnline()) candidates.add(candidate);
        }
        if (candidates.isEmpty()) return null;
        return candidates.get(random.nextInt(candidates.size()));
    }

    private CompletableFuture<Void> ensureChunkLoaded(Location location) {
        CompletableFuture<Void> future = new CompletableFuture<>();
        if (location == null || location.getWorld() == null) {
            future.complete(null);
            return future;
        }
        Bukkit.getScheduler().runTask(plugin, () -> {
            try {
                if (!location.getChunk().isLoaded()) {
                    location.getChunk().load(true);
                }
                future.complete(null);
            } catch (Exception ex) {
                future.completeExceptionally(ex);
            }
        });
        return future;
    }

    private void performSwap(Player spark, Player target, Location sparkLoc, Location targetLoc,
            Vector sparkVelocity, Vector targetVelocity, SessionGameContext context) {
        // Re-check: the round may have ended, or either player died/left, while chunks loaded.
        GameState gameState = context.getGameState();
        if (!gameState.isGameActive() || !context.getPhaseManager().isPhase(GamePhase.SWIPE)) return;
        if (!spark.isOnline() || !target.isOnline()) return;
        if (!gameState.isAlive(spark.getUniqueId()) || !gameState.isAlive(target.getUniqueId())) return;

        Set<UUID> alivePlayerIds = gameState.getAlivePlayerIds();
        List<Player> viewers = new ArrayList<>();
        for (UUID uuid : alivePlayerIds) {
            Player player = Bukkit.getPlayer(uuid);
            if (player == null || !player.isOnline()) continue;
            if (player.equals(spark) || player.equals(target)) continue;
            if (player.canSee(spark) || player.canSee(target)) viewers.add(player);
        }

        try {
            for (Player viewer : viewers) {
                try { viewer.hidePlayer(plugin, spark); } catch (Exception ignored) {}
                try { viewer.hidePlayer(plugin, target); } catch (Exception ignored) {}
            }

            spark.teleport(targetLoc);
            target.teleport(sparkLoc);

            spark.setVelocity(targetVelocity);
            target.setVelocity(sparkVelocity);
            spark.setRotation(targetLoc.getYaw(), targetLoc.getPitch());
            target.setRotation(sparkLoc.getYaw(), sparkLoc.getPitch());
            spark.setFallDistance(0f);
            target.setFallDistance(0f);

            // Re-show next tick so clients get a fresh spawn instead of a slide.
            Bukkit.getScheduler().runTask(plugin, () -> {
                for (Player viewer : viewers) {
                    try { viewer.showPlayer(plugin, spark); } catch (Exception ignored) {}
                    try { viewer.showPlayer(plugin, target); } catch (Exception ignored) {}
                }
            });
        } catch (Exception ex) {
            plugin.getLogger().warning("Spark Swap failed: " + ex.getMessage());
        }
    }
}
