package net.frostonia.bridge;

import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Animals;
import org.bukkit.entity.Player;
import org.bukkit.entity.Tameable;
import org.bukkit.entity.Villager;
import org.bukkit.entity.WanderingTrader;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerBucketEmptyEvent;

import java.sql.PreparedStatement;
import java.sql.Timestamp;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;

/**
 * Raid tracking: counts what each player does in each 16x16 chunk (blocks broken and placed,
 * containers opened, villagers/pets/animals killed, fire, lava, TNT) and writes the counts to
 * {@code frostbot.mc_grief} once a minute, one row per hour. Nothing per block is kept, so the
 * table stays small. The bot compares who built a chunk with who is breaking in it ({@code frst raids}).
 */
final class Grief implements Listener {
    private static final Set<InventoryType> CONTAINERS = EnumSet.of(InventoryType.CHEST, InventoryType.BARREL,
        InventoryType.SHULKER_BOX, InventoryType.HOPPER, InventoryType.DISPENSER, InventoryType.DROPPER,
        InventoryType.FURNACE, InventoryType.BLAST_FURNACE, InventoryType.SMOKER, InventoryType.BREWING);

    private record Key(long hour, String uuid, String name, String dim, int cx, int cz, String kind) {}

    private final Bridge bridge;
    private Map<Key, Integer> pending = new HashMap<>();

    Grief(Frostonia plugin, Bridge bridge) {
        this.bridge = bridge;
        Bukkit.getScheduler().runTaskTimer(plugin, this::flush, 20L * 60, 20L * 60);
    }

    private void bump(Player p, Location l, String kind) {
        if (l == null || l.getWorld() == null) return;
        long hour = System.currentTimeMillis() / 3_600_000L * 3_600_000L;
        pending.merge(new Key(hour, p.getUniqueId().toString(), p.getName(), l.getWorld().getName(),
            l.getBlockX() >> 4, l.getBlockZ() >> 4, kind), 1, Integer::sum);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent e) {
        bump(e.getPlayer(), e.getBlock().getLocation(), "break");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent e) {
        bump(e.getPlayer(), e.getBlock().getLocation(), "place");
        if (e.getBlock().getType() == Material.TNT) bump(e.getPlayer(), e.getBlock().getLocation(), "tnt");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onOpen(InventoryOpenEvent e) {
        if (!(e.getPlayer() instanceof Player p) || !CONTAINERS.contains(e.getInventory().getType())) return;
        bump(p, e.getInventory().getLocation(), "open");
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onKill(EntityDeathEvent e) {
        Player killer = e.getEntity().getKiller();
        if (killer == null) return;
        String kind = e.getEntity() instanceof Villager || e.getEntity() instanceof WanderingTrader ? "kill_villager"
            : e.getEntity() instanceof Tameable t && t.isTamed() ? "kill_pet"
            : e.getEntity() instanceof Animals ? "kill_animal" : null;
        if (kind != null) bump(killer, e.getEntity().getLocation(), kind);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onIgnite(BlockIgniteEvent e) {
        if (e.getPlayer() != null) bump(e.getPlayer(), e.getBlock().getLocation(), "fire");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onLava(PlayerBucketEmptyEvent e) {
        if (e.getBucket() == Material.LAVA_BUCKET) bump(e.getPlayer(), e.getBlock().getLocation(), "lava");
    }

    /** Writes the counts collected since the last call. Also called when the plugin stops. */
    void flush() {
        if (pending.isEmpty()) return;
        Map<Key, Integer> batch = pending;
        pending = new HashMap<>();
        bridge.submit(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                "insert into frostbot.mc_grief (bucket, mc_uuid, mc_name, dim, cx, cz, kind, n) values (?, ?, ?, ?, ?, ?, ?, ?) "
                    + "on conflict (bucket, mc_uuid, dim, cx, cz, kind) do update set n = frostbot.mc_grief.n + excluded.n, mc_name = excluded.mc_name")) {
                for (var en : batch.entrySet()) {
                    Key k = en.getKey();
                    ps.setTimestamp(1, new Timestamp(k.hour));
                    ps.setString(2, k.uuid);
                    ps.setString(3, k.name);
                    ps.setString(4, k.dim);
                    ps.setInt(5, k.cx);
                    ps.setInt(6, k.cz);
                    ps.setString(7, k.kind);
                    ps.setInt(8, en.getValue());
                    ps.addBatch();
                }
                ps.executeBatch();
            }
        });
    }
}
