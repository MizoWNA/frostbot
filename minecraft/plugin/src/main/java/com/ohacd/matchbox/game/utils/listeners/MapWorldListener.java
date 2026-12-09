package com.ohacd.matchbox.game.utils.listeners;

import com.ohacd.matchbox.Matchbox;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.CreatureSpawnEvent;

/**
 * Game maps share the server with the SMP, so mob spawning can't be turned off with a global
 * gamerule: natural spawns are cancelled only inside map dimensions.
 */
public class MapWorldListener implements Listener {
    private final Matchbox plugin;

    public MapWorldListener(Matchbox plugin) {
        this.plugin = plugin;
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onSpawn(CreatureSpawnEvent event) {
        switch (event.getSpawnReason()) {
            case NATURAL, REINFORCEMENTS, PATROL, RAID, TRAP, VILLAGE_INVASION -> {
                var world = event.getLocation().getWorld();
                if (world == null || world.getKey().getNamespace().equals("minecraft")) {
                    return; // never touch the SMP's own overworld/nether/end
                }
                var maps = plugin.getMapRegistry();
                if (maps != null && maps.forWorld(world) != null) {
                    event.setCancelled(true);
                }
            }
            default -> { }
        }
    }
}
