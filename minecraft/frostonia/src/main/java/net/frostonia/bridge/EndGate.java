package net.frostonia.bridge;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityPortalEvent;
import org.bukkit.event.player.PlayerPortalEvent;

import java.util.List;
import java.util.Locale;

/**
 * {@code /theend [open|close|status]}: keeps people out of The End until admins open it. The setting
 * is {@code end-open} in plugins/Frostonia/config.yml (closed by default) and survives restarts.
 * People already in The End can still leave; ops (frostonia.end.bypass) can always go in.
 */
final class EndGate implements Listener, CommandExecutor, TabCompleter {
    private final Frostonia plugin;

    EndGate(Frostonia plugin) {
        this.plugin = plugin;
        plugin.getConfig().addDefault("end-open", false);
        plugin.getConfig().options().copyDefaults(true);
        plugin.saveConfig();
    }

    private boolean open() {
        return plugin.getConfig().getBoolean("end-open", false);
    }

    private static boolean intoEnd(World to) {
        return to != null && to.getEnvironment() == World.Environment.THE_END;
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onPortal(PlayerPortalEvent e) {
        if (open() || e.getTo() == null || !intoEnd(e.getTo().getWorld())) return;
        Player p = e.getPlayer();
        if (p.hasPermission("frostonia.end.bypass")) return;
        e.setCancelled(true);
        p.sendMessage(Component.text("The End is closed for now. It will open soon!", NamedTextColor.RED));
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onEntityPortal(EntityPortalEvent e) {
        if (!open() && e.getTo() != null && intoEnd(e.getTo().getWorld())) e.setCancelled(true);
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        String sub = args.length > 0 ? args[0].toLowerCase(Locale.ROOT) : "status";
        switch (sub) {
            case "open" -> {
                plugin.getConfig().set("end-open", true);
                plugin.saveConfig();
                Bukkit.broadcast(Component.text("The End is now OPEN!", NamedTextColor.LIGHT_PURPLE));
            }
            case "close" -> {
                plugin.getConfig().set("end-open", false);
                plugin.saveConfig();
                sender.sendMessage("The End is closed. Anyone already inside can still leave.");
            }
            case "status" -> sender.sendMessage("The End is " + (open() ? "OPEN." : "closed. Open it with /theend open"));
            default -> sender.sendMessage("Usage: /theend [open|close|status]");
        }
        return true;
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        return args.length == 1 ? List.of("open", "close", "status") : List.of();
    }
}
