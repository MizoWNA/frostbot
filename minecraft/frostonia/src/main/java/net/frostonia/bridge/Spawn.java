package net.frostonia.bridge;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.GameRules;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabExecutor;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;

import java.util.List;
import java.util.Locale;

/**
 * {@code /setspawn} (admins): the world spawn becomes the exact block you're standing on,
 * facing where you face, and the respawn radius goes to 0 so new players and deaths without a
 * bed land right there too. {@code /spawn}: teleports there, with a cooldown (10 minutes by
 * default, counted from the last use) that admins change with {@code /spawncooldown}.
 * The spot and the cooldown live in config.yml; the last use is stored on the player.
 */
final class Spawn implements TabExecutor {
    private static final long DEFAULT_COOLDOWN = 600;

    private final Frostonia plugin;
    private final NamespacedKey usedKey;

    Spawn(Frostonia plugin) {
        this.plugin = plugin;
        this.usedKey = new NamespacedKey(plugin, "spawn_used");
        plugin.getConfig().addDefault("spawn-cooldown-seconds", DEFAULT_COOLDOWN);
        plugin.getConfig().options().copyDefaults(true);
        plugin.saveConfig();
    }

    private long cooldownSeconds() {
        return Math.max(0, plugin.getConfig().getLong("spawn-cooldown-seconds", DEFAULT_COOLDOWN));
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        switch (command.getName().toLowerCase(Locale.ROOT)) {
            case "setspawn" -> setSpawn(sender);
            case "spawn" -> spawn(sender);
            case "spawncooldown" -> cooldownCommand(sender, args);
            default -> { return false; }
        }
        return true;
    }

    // ---------------------------------------------------------------- /setspawn

    private void setSpawn(CommandSender sender) {
        if (!(sender instanceof Player p)) {
            sender.sendMessage("Stand where the spawn should be and run this in game.");
            return;
        }
        Location here = p.getLocation();
        World world = here.getWorld();
        // The middle of the block you're standing in, facing the way you face (rounded to 45°).
        float yaw = Math.round(here.getYaw() / 45f) * 45f;
        Location spot = new Location(world, here.getBlockX() + 0.5, here.getBlockY(), here.getBlockZ() + 0.5, yaw, 0f);
        if (!world.setSpawnLocation(spot)) {
            p.sendMessage(Component.text("This world can't have a spawn point. Use the overworld.", NamedTextColor.RED));
            return;
        }
        world.setGameRule(GameRules.RESPAWN_RADIUS, 0); // exactly here, not scattered around it
        var c = plugin.getConfig();
        c.set("spawn.world", world.getName());
        c.set("spawn.x", spot.getX());
        c.set("spawn.y", spot.getY());
        c.set("spawn.z", spot.getZ());
        c.set("spawn.yaw", (double) yaw);
        plugin.saveConfig();
        plugin.getLogger().info(p.getName() + " set the spawn to " + world.getName() + " " + here.getBlockX() + " " + here.getBlockY() + " " + here.getBlockZ());
        p.sendMessage(Component.text("Spawn set to " + here.getBlockX() + " " + here.getBlockY() + " " + here.getBlockZ()
            + " in " + world.getName() + ". New players and deaths without a bed land here, and /spawn brings people here."
            + " Spawn protection (/spawnprotect) now centres here too.", NamedTextColor.GREEN));
    }

    /** The /setspawn spot, or the main world's spawn if none was set (or its world is gone). */
    Location spot() {
        var c = plugin.getConfig();
        World world = c.isString("spawn.world") ? Bukkit.getWorld(c.getString("spawn.world")) : null;
        if (world == null) return Bukkit.getWorlds().getFirst().getSpawnLocation();
        return new Location(world, c.getDouble("spawn.x"), c.getDouble("spawn.y"), c.getDouble("spawn.z"), (float) c.getDouble("spawn.yaw"), 0f);
    }

    // ---------------------------------------------------------------- /spawn

    private void spawn(CommandSender sender) {
        if (!(sender instanceof Player p)) {
            sender.sendMessage("Only players can go to spawn.");
            return;
        }
        if (plugin.inMatchboxGame(p)) {
            p.sendMessage(Component.text("You can't go to spawn during a game.", NamedTextColor.RED));
            return;
        }
        PersistentDataContainer data = p.getPersistentDataContainer();
        long used = data.getOrDefault(usedKey, PersistentDataType.LONG, 0L);
        long left = used + cooldownSeconds() * 1000 - System.currentTimeMillis();
        if (left > 0 && !p.hasPermission("frostonia.spawn.nocooldown")) {
            p.sendMessage(Component.text("You can use /spawn again in " + Homes.format((left + 999) / 1000) + ".", NamedTextColor.RED));
            return;
        }
        p.teleportAsync(spot()).thenAccept(ok -> {
            if (!ok) {
                p.sendMessage(Component.text("Couldn't take you to spawn, try again.", NamedTextColor.RED));
                return;
            }
            p.getPersistentDataContainer().set(usedKey, PersistentDataType.LONG, System.currentTimeMillis());
            long cd = cooldownSeconds();
            p.sendMessage(Component.text("Welcome to spawn." + (cd > 0 ? " Next /spawn in " + Homes.format(cd) + "." : ""), NamedTextColor.GREEN));
        });
    }

    // ---------------------------------------------------------------- /spawncooldown (admins)

    private void cooldownCommand(CommandSender sender, String[] args) {
        if (args.length == 0) {
            long cd = cooldownSeconds();
            sender.sendMessage(Component.text("Spawn cooldown: " + (cd == 0 ? "off" : Homes.format(cd)) + ". "
                + "Change it with /spawncooldown <time> (like 10m, 1h, 30s, off), or clear someone's with /spawncooldown reset <player>.",
                NamedTextColor.AQUA));
            return;
        }
        if (args[0].equalsIgnoreCase("reset")) {
            Player target = args.length > 1 ? Bukkit.getPlayerExact(args[1]) : null;
            if (target == null) {
                sender.sendMessage(Component.text("Usage: /spawncooldown reset <online player>", NamedTextColor.RED));
                return;
            }
            target.getPersistentDataContainer().remove(usedKey);
            sender.sendMessage(Component.text(target.getName() + " can use /spawn right away now.", NamedTextColor.GREEN));
            return;
        }
        long seconds = Homes.parse(args[0]);
        if (seconds < 0) {
            sender.sendMessage(Component.text("Couldn't read '" + args[0] + "'. Use something like 10m, 1h, 1h30m, 90s or off.", NamedTextColor.RED));
            return;
        }
        plugin.getConfig().set("spawn-cooldown-seconds", seconds);
        plugin.saveConfig();
        plugin.getLogger().info(sender.getName() + " set the spawn cooldown to " + (seconds == 0 ? "off" : Homes.format(seconds)));
        sender.sendMessage(Component.text(seconds == 0 ? "Spawn cooldown turned off." : "Spawn cooldown is now " + Homes.format(seconds) + ".", NamedTextColor.GREEN));
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        if (!command.getName().equalsIgnoreCase("spawncooldown")) return List.of();
        if (args.length == 1) {
            return List.of("10m", "5m", "30m", "1h", "off", "reset").stream().filter(o -> o.startsWith(args[0].toLowerCase(Locale.ROOT))).toList();
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("reset")) {
            return Bukkit.getOnlinePlayers().stream().map(Player::getName)
                .filter(n -> n.toLowerCase(Locale.ROOT).startsWith(args[1].toLowerCase(Locale.ROOT))).toList();
        }
        return List.of();
    }
}
