package net.frostonia.bridge;

import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.NamespacedKey;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabExecutor;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.persistence.PersistentDataType;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * News from Discord ({@code frst mc news}) as boss bars at the top of the screen, one per item.
 * {@code <t:unix>} / {@code <t:unix:R>} (Discord timestamps) become live countdowns and the bar
 * fills up as the time gets closer. {@code /news hide} hides what's there now (new news shows
 * again), {@code /news} brings it back and repeats it in chat. Hidden during Matchbox games.
 */
final class News implements TabExecutor, Listener {
    private static final Pattern TIMESTAMP = Pattern.compile("<t:(-?\\d{1,13})(?::[tTdDfFR])?>");
    private static final int MAX_BARS = 3;

    private final Frostonia plugin;
    private final NamespacedKey hiddenKey;
    private List<Bridge.News> items = List.of(); // main thread only
    private final Map<Long, BossBar> bars = new HashMap<>();

    News(Frostonia plugin) {
        this.plugin = plugin;
        this.hiddenKey = new NamespacedKey(plugin, "news_hidden");
        Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 20L, 20L);
    }

    /** From the bridge thread whenever the news list is (re)read. */
    void update(List<Bridge.News> fresh) {
        Bukkit.getScheduler().runTask(plugin, () -> {
            items = List.copyOf(fresh);
            tick();
        });
    }

    private List<Bridge.News> current() {
        long now = System.currentTimeMillis();
        List<Bridge.News> out = new ArrayList<>();
        for (Bridge.News n : items) if (n.expiresAt() == 0 || n.expiresAt() > now) out.add(n);
        return out.size() > MAX_BARS ? out.subList(out.size() - MAX_BARS, out.size()) : out;
    }

    private long hiddenUpTo(Player p) {
        return p.getPersistentDataContainer().getOrDefault(hiddenKey, PersistentDataType.LONG, 0L);
    }

    /** Every second: refresh countdowns and who sees which bar. */
    private void tick() {
        long now = System.currentTimeMillis();
        List<Bridge.News> shown = current();
        Map<Long, BossBar> keep = new HashMap<>();
        for (Bridge.News n : shown) {
            BossBar bar = bars.remove(n.id());
            if (bar == null) bar = BossBar.bossBar(Component.empty(), 1f, BossBar.Color.BLUE, BossBar.Overlay.PROGRESS);
            bar.name(Component.text(render(n.text(), now), NamedTextColor.WHITE));
            bar.progress(progress(n, now));
            keep.put(n.id(), bar);
        }
        for (BossBar gone : bars.values()) for (Player p : Bukkit.getOnlinePlayers()) p.hideBossBar(gone);
        bars.clear();
        bars.putAll(keep);
        for (Player p : Bukkit.getOnlinePlayers()) {
            long hidden = hiddenUpTo(p);
            boolean inGame = plugin.inMatchboxGame(p);
            for (Map.Entry<Long, BossBar> e : bars.entrySet()) {
                if (!inGame && e.getKey() > hidden) p.showBossBar(e.getValue());
                else p.hideBossBar(e.getValue());
            }
        }
    }

    /** Discord timestamps → "in 2h 14m" (or "now" once passed); Discord formatting stripped. */
    static String render(String text, long now) {
        Matcher m = TIMESTAMP.matcher(text);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            long left = (Long.parseLong(m.group(1)) * 1000 - now) / 1000;
            m.appendReplacement(out, Matcher.quoteReplacement(left > 0 ? "in " + Homes.format(left) : "now"));
        }
        m.appendTail(out);
        return out.toString().replaceAll("\\*\\*|__|~~|`", "").trim();
    }

    /** Fills up from when the news was posted to the first countdown in it; full if there's none. */
    static float progress(Bridge.News n, long now) {
        Matcher m = TIMESTAMP.matcher(n.text());
        if (!m.find()) return 1f;
        long target = Long.parseLong(m.group(1)) * 1000;
        if (target <= n.createdAt()) return 1f;
        return (float) Math.max(0, Math.min(1, (double) (now - n.createdAt()) / (target - n.createdAt())));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent event) {
        Player p = event.getPlayer();
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!p.isOnline()) return;
            tick();
            long hidden = hiddenUpTo(p);
            if (current().stream().anyMatch(n -> n.id() > hidden) && !plugin.inMatchboxGame(p)) {
                p.sendMessage(Component.text("News is at the top of your screen. ", NamedTextColor.AQUA)
                    .append(Component.text("/news hide", NamedTextColor.WHITE))
                    .append(Component.text(" hides it until there's something new.", NamedTextColor.GRAY)));
            }
        }, 40L);
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        List<Bridge.News> shown = current();
        if (args.length > 0 && args[0].equalsIgnoreCase("hide")) {
            if (!(sender instanceof Player p)) return true;
            long max = shown.stream().mapToLong(Bridge.News::id).max().orElse(0);
            p.getPersistentDataContainer().set(hiddenKey, PersistentDataType.LONG, Math.max(max, hiddenUpTo(p)));
            tick();
            p.sendMessage(Component.text("News hidden. New news will still show up; /news brings this back.", NamedTextColor.GRAY));
            return true;
        }
        if (shown.isEmpty()) {
            sender.sendMessage(Component.text("No news right now.", NamedTextColor.GRAY));
            return true;
        }
        long now = System.currentTimeMillis();
        sender.sendMessage(Component.text("News:", NamedTextColor.AQUA));
        for (Bridge.News n : shown) sender.sendMessage(Component.text("- " + render(n.text(), now), NamedTextColor.WHITE));
        if (sender instanceof Player p) {
            p.getPersistentDataContainer().remove(hiddenKey);
            tick();
            p.sendMessage(Component.text("/news hide hides it again.", NamedTextColor.GRAY));
        }
        return true;
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        return args.length == 1 && "hide".startsWith(args[0].toLowerCase()) ? List.of("hide") : List.of();
    }
}
