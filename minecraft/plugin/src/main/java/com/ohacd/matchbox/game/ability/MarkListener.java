package com.ohacd.matchbox.game.ability;

import com.ohacd.matchbox.game.GameActionPort;
import com.ohacd.matchbox.game.SessionGameContext;
import com.ohacd.matchbox.game.utils.GamePhase;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;

/**
 * Marking, as in the original Matchbox: right-click another player with an
 * empty hand. The Spark's mark kills at round end; the Medic's mark protects.
 *
 * Every empty-hand right-click between two living players is cancelled and
 * handled identically regardless of role, so an innocent doing it looks exactly
 * like the Spark or Medic doing it. The role check happens inside
 * {@link GameActionPort#handleMark}.
 */
public class MarkListener implements AbilityHandler {
    private final GameActionPort gameManager;

    public MarkListener(GameActionPort gameManager) {
        this.gameManager = gameManager;
    }

    @Override
    public void handlePlayerInteractEntity(PlayerInteractEntityEvent event, SessionGameContext context) {
        if (!(event.getRightClicked() instanceof Player target)) return;
        // The event fires once per hand; only the main hand counts.
        if (event.getHand() != EquipmentSlot.HAND) return;
        if (!context.getPhaseManager().isPhase(GamePhase.SWIPE)) return;

        Player actor = event.getPlayer();
        if (!context.getGameState().isAlive(actor.getUniqueId())) return;
        if (!context.getGameState().isAlive(target.getUniqueId())) return;

        ItemStack held = actor.getInventory().getItemInMainHand();
        if (held != null && !held.getType().isAir()) return;

        event.setCancelled(true);
        gameManager.handleMark(actor, target);
    }
}
