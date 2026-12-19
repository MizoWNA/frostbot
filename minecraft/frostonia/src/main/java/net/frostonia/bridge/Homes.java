package net.frostonia.bridge;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabExecutor;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * {@code /sethome} saves one home per player, {@code /home} teleports there, with a cooldown
 * between uses (default 1 hour). Home and last use are stored on the player (their data file),
 * so they survive restarts. The cooldown length is in config.yml ({@code home-cooldown-seconds})
 * and admins change it in game with {@code /homecooldown}; a change applies to everyone at once
 * because only the time of last use is stored.
 */
final class Homes implements TabExecutor {
    private static final Pattern DURATION = Pattern.compile("(\\d+)([dhms])");

    private final Frostonia plugin;
    private final NamespacedKey homeKey;
    private final NamespacedKey usedKey;

    Homes(Frostonia plugin) {
        this.plugin = plugin;
        this.homeKey = new NamespacedKey(plugin, "home");
        this.usedKey = new NamespacedKey(plugin, "home_used");
        plugin.getConfig().addDefault("home-cooldown-seconds", 3600L);
        plugin.getConfig().options().copyDefaults(true);
        plugin.saveConfig();
    }

    private long cooldownSeconds() {
        return Math.max(0, plugin.getConfig().getLong("home-cooldown-seconds", 3600L));
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        switch (command.getName().toLowerCase(Locale.ROOT)) {
            case "sethome" -> setHome(sender);
            case "home" -> home(sender);
            case "homecooldown" -> cooldownCommand(sender, args);
            default -> { return false; }
        }
        return true;
    }

    // ---------------------------------------------------------------- /sethome, /home

    private void setHome(CommandSender sender) {
        if (!(sender instanceof Player p)) {
            sender.sendMessage("Only players have a home.");
            return;
        }
        if (plugin.inMatchboxGame(p)) {
            p.sendMessage(Component.text("You can't set a home during a game.", NamedTextColor.RED));
            return;
        }
        Location l = p.getLocation();
        p.getPersistentDataContainer().set(homeKey, PersistentDataType.STRING, l.getWorld().getUID() + ";"
            + l.getX() + ";" + l.getY() + ";" + l.getZ() + ";" + l.getYaw() + ";" + l.getPitch());
        p.sendMessage(Component.text("Home set at " + l.getBlockX() + " " + l.getBlockY() + " " + l.getBlockZ()
            + ". Use /home to come back here.", NamedTextColor.GREEN));
        if (plugin.worldMap != null) plugin.worldMap.publishHome(p);
    }

    private void home(CommandSender sender) {
        if (!(sender instanceof Player p)) {
            sender.sendMessage("Only players have a home.");
            return;
        }
        if (plugin.inMatchboxGame(p)) {
            p.sendMessage(Component.text("You can't go home during a game.", NamedTextColor.RED));
            return;
        }
        PersistentDataContainer data = p.getPersistentDataContainer();
        Location home = readHome(data.get(homeKey, PersistentDataType.STRING));
        if (home == null) {
            p.sendMessage(Component.text(data.has(homeKey) ? "Your home's world is gone. Set a new one with /sethome."
                : "You don't have a home yet. Stand where you want it and type /sethome.", NamedTextColor.RED));
            return;
        }
        long used = data.getOrDefault(usedKey, PersistentDataType.LONG, 0L);
        long left = used + cooldownSeconds() * 1000 - System.currentTimeMillis();
        if (left > 0) {
            p.sendMessage(Component.text("You can use /home again in " + format((left + 999) / 1000) + ".", NamedTextColor.RED));
            return;
        }
        p.teleportAsync(home).thenAccept(ok -> {
            if (!ok) {
                p.sendMessage(Component.text("Couldn't take you home, try again.", NamedTextColor.RED));
                return;
            }
            p.getPersistentDataContainer().set(usedKey, PersistentDataType.LONG, System.currentTimeMillis());
            long cd = cooldownSeconds();
            p.sendMessage(Component.text("Welcome home." + (cd > 0 ? " Next /home in " + format(cd) + "." : ""), NamedTextColor.GREEN));
        });
    }

    private static Location readHome(String s) {
        if (s == null) return null;
        String[] f = s.split(";");
        if (f.length != 6) return null;
        try {
            World w = Bukkit.getWorld(UUID.fromString(f[0]));
            if (w == null) return null;
            return new Location(w, Double.parseDouble(f[1]), Double.parseDouble(f[2]), Double.parseDouble(f[3]),
                Float.parseFloat(f[4]), Float.parseFloat(f[5]));
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    // ---------------------------------------------------------------- /homecooldown (admins)

    private void cooldownCommand(CommandSender sender, String[] args) {
        if (args.length == 0) {
            long cd = cooldownSeconds();
            sender.sendMessage(Component.text("Home cooldown: " + (cd == 0 ? "off" : format(cd)) + ". "
                + "Change it with /homecooldown <time> (like 1h, 30m, 1h30m, off), or clear someone's with /homecooldown reset <player>.",
                NamedTextColor.AQUA));
            return;
        }
        if (args[0].equalsIgnoreCase("reset")) {
            Player target = args.length > 1 ? Bukkit.getPlayerExact(args[1]) : null;
            if (target == null) {
                sender.sendMessage(Component.text("Usage: /homecooldown reset <online player>", NamedTextColor.RED));
                return;
            }
            target.getPersistentDataContainer().remove(usedKey);
            sender.sendMessage(Component.text(target.getName() + " can use /home right away now.", NamedTextColor.GREEN));
            return;
        }
        long seconds = parse(args[0]);
        if (seconds < 0) {
            sender.sendMessage(Component.text("Couldn't read '" + args[0] + "'. Use something like 1h, 30m, 1h30m, 90s or off.", NamedTextColor.RED));
            return;
        }
        plugin.getConfig().set("home-cooldown-seconds", seconds);
        plugin.saveConfig();
        plugin.getLogger().info(sender.getName() + " set the home cooldown to " + (seconds == 0 ? "off" : format(seconds)));
        sender.sendMessage(Component.text(seconds == 0 ? "Home cooldown turned off." : "Home cooldown is now " + format(seconds) + ".", NamedTextColor.GREEN));
    }

    /** "1h30m", "45m", "90s", "2d", a bare number (minutes), "off"/"0". -1 if unreadable. */
    static long parse(String s) {
        s = s.toLowerCase(Locale.ROOT).trim();
        if (s.equals("off") || s.equals("none")) return 0;
        if (s.matches("\\d{1,6}")) return Long.parseLong(s) * 60;
        if (!s.matches("(\\d{1,6}[dhms])+")) return -1;
        long total = 0;
        Matcher m = DURATION.matcher(s);
        while (m.find()) {
            long n = Long.parseLong(m.group(1));
            total += switch (m.group(2)) {
                case "d" -> n * 86400;
                case "h" -> n * 3600;
                case "m" -> n * 60;
                default -> n;
            };
        }
        return total;
    }

    static String format(long seconds) {
        long d = seconds / 86400, h = seconds % 86400 / 3600, m = seconds % 3600 / 60, s = seconds % 60;
        List<String> parts = new ArrayList<>();
        if (d > 0) parts.add(d + "d");
        if (h > 0) parts.add(h + "h");
        if (m > 0) parts.add(m + "m");
        if (s > 0 && d == 0 && h == 0) parts.add(s + "s");
        return parts.isEmpty() ? "0s" : String.join(" ", parts);
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        if (!command.getName().equalsIgnoreCase("homecooldown")) return List.of();
        if (args.length == 1) {
            return List.of("1h", "30m", "2h", "off", "reset").stream().filter(o -> o.startsWith(args[0].toLowerCase(Locale.ROOT))).toList();
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("reset")) {
            return Bukkit.getOnlinePlayers().stream().map(Player::getName)
                .filter(n -> n.toLowerCase(Locale.ROOT).startsWith(args[1].toLowerCase(Locale.ROOT))).toList();
        }
        return List.of();
    }
}
