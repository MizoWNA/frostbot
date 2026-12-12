package net.frostonia.bridge;

import org.bukkit.Bukkit;
import org.bukkit.OfflinePlayer;
import org.bukkit.Statistic;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

import java.sql.PreparedStatement;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.List;

/**
 * Publishes each player's playtime, deaths, kills and last seen to {@code frostbot.mc_stats}
 * for {@code frst mc profile} and the Discord playtime roles: everyone once at startup, online
 * players every 5 minutes, and a player when they join or leave.
 */
final class Stats implements Listener {
    private record Row(String uuid, String name, String skin, long ticks, int deaths, int playerKills, int mobKills, long lastSeen) {}

    private final Frostonia plugin;
    private final Bridge bridge;

    Stats(Frostonia plugin, Bridge bridge) {
        this.plugin = plugin;
        this.bridge = bridge;
        Bukkit.getScheduler().runTaskLater(plugin, this::sweepEveryone, 20L * 20);
        Bukkit.getScheduler().runTaskTimer(plugin, this::sweepOnline, 20L * 300, 20L * 300);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent e) {
        publish(List.of(row(e.getPlayer(), System.currentTimeMillis())));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent e) {
        publish(List.of(row(e.getPlayer(), System.currentTimeMillis())));
    }

    private void sweepOnline() {
        List<Row> rows = new ArrayList<>();
        long now = System.currentTimeMillis();
        for (Player p : Bukkit.getOnlinePlayers()) rows.add(row(p, now));
        publish(rows);
    }

    /** Everyone who has played (offline players' stats are read from their files). */
    private void sweepEveryone() {
        List<Row> rows = new ArrayList<>();
        for (OfflinePlayer p : Bukkit.getOfflinePlayers()) {
            if (!p.hasPlayedBefore() || p.getName() == null) continue;
            try {
                rows.add(p instanceof Player online ? row(online, System.currentTimeMillis()) : row(p, p.getLastSeen()));
            } catch (RuntimeException ignored) { // unreadable stats file: skip them
            }
        }
        publish(rows);
        plugin.getLogger().info("Published stats for " + rows.size() + " players.");
    }

    private static Row row(Player p, long lastSeen) {
        Row base = row((OfflinePlayer) p, lastSeen);
        return new Row(base.uuid, p.getName(), Frostonia.skinId(p), base.ticks, base.deaths, base.playerKills, base.mobKills, lastSeen);
    }

    private static Row row(OfflinePlayer p, long lastSeen) {
        return new Row(p.getUniqueId().toString(), p.getName(), null, p.getStatistic(Statistic.PLAY_ONE_MINUTE),
            p.getStatistic(Statistic.DEATHS), p.getStatistic(Statistic.PLAYER_KILLS), p.getStatistic(Statistic.MOB_KILLS), lastSeen);
    }

    private void publish(List<Row> rows) {
        if (rows.isEmpty()) return;
        bridge.submit(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                "insert into frostbot.mc_stats (mc_uuid, mc_name, skin, play_ticks, deaths, player_kills, mob_kills, last_seen, updated_at) "
                    + "values (?, ?, ?, ?, ?, ?, ?, ?, now()) on conflict (mc_uuid) do update set mc_name = excluded.mc_name, "
                    + "skin = coalesce(excluded.skin, frostbot.mc_stats.skin), play_ticks = excluded.play_ticks, deaths = excluded.deaths, "
                    + "player_kills = excluded.player_kills, mob_kills = excluded.mob_kills, "
                    + "last_seen = greatest(excluded.last_seen, frostbot.mc_stats.last_seen), updated_at = now()")) {
                for (Row r : rows) {
                    ps.setString(1, r.uuid);
                    ps.setString(2, r.name);
                    ps.setString(3, r.skin);
                    ps.setLong(4, r.ticks);
                    ps.setInt(5, r.deaths);
                    ps.setInt(6, r.playerKills);
                    ps.setInt(7, r.mobKills);
                    ps.setTimestamp(8, r.lastSeen > 0 ? new Timestamp(r.lastSeen) : null);
                    ps.addBatch();
                }
                ps.executeBatch();
            }
        });
    }
}
