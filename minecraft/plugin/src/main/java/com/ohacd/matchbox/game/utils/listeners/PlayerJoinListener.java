package com.ohacd.matchbox.game.utils.listeners;

import com.ohacd.matchbox.Matchbox;
import com.ohacd.matchbox.game.utils.CheckProjectVersion;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.title.Title;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

import java.time.Duration;

/**
 * Handles welcome messages when players join the server.
 */
public class PlayerJoinListener implements Listener {
    private final Matchbox plugin;
    // Keeps track of the version and the current status of the project
    private final String currentVersion = Matchbox.getInstance().getCurrentVersion();
    private final String projectStatus = Matchbox.getInstance().getProjectStatus();
    private final String updateName = Matchbox.getInstance().getUpdateName();

    public PlayerJoinListener(Matchbox plugin, CheckProjectVersion unusedVersionChecker) {
        this.plugin = plugin;
    }
    
    @EventHandler
    public void onPlayerJoin(PlayerJoinEvent event) {
        Player player = event.getPlayer();
        sendToLobby(player);

        boolean joinMessageEnabled = plugin.getConfig().getBoolean("join-message.enabled", false);

        if (joinMessageEnabled) {
            // Show title welcome message
            Component title = Component.text("§6§lWelcome to Matchbox!");
            Component subtitle = Component.text("§7A Social Deduction Game for Minecraft");
            
            Title welcomeTitle = Title.title(
                title,
                subtitle,
                Title.Times.times(
                    Duration.ofMillis(500),  // fade in
                    Duration.ofSeconds(3),    // stay
                    Duration.ofMillis(500)   // fade out
                )
            );
            
            player.showTitle(welcomeTitle);
            
            // Send welcome message after a short delay
            plugin.getServer().getScheduler().runTaskLater(
                plugin,
                () -> {
                    if (player.isOnline()) {
                        player.sendMessage("§6§l━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
                        player.sendMessage("§e§lMatchbox §7- Social Deduction Game");
                        player.sendMessage("");
                        player.sendMessage("§7Matchbox is a §e7-player social deduction game §7where");
                        player.sendMessage("§7players must work together to identify the §cSpark §7(impostor)");
                        player.sendMessage("§7while the Spark tries to eliminate everyone.");
                        player.sendMessage("");
                        player.sendMessage("§7Current Version: §e" + currentVersion + " §7(" + updateName + ")");
                        player.sendMessage("§7Status: §d" + projectStatus); // " §7- Ready for gameplay"
                        player.sendMessage("");
                        player.sendMessage("§7Found a bug or have suggestions?");
                        player.sendMessage("§7Join our Discord: §9§nhttps://discord.gg/BTDP3APfq8");
                        player.sendMessage("§6§l━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
                    }
                },
                40L // 2 seconds delay (20 ticks = 1 second)
            );
        }

        // Upstream's per-join update check was removed: it compares this fork against
        // the original plugin on Modrinth and would tell players to "update" to it.
    }

    /**
     * Someone joining who isn't playing a running game gets their survival state back if a backup
     * is pending (they left mid-game, or the server stopped during a game or preview). Otherwise
     * they go to the lobby, if one is enabled (off on the SMP: you join where you logged out).
     */
    private void sendToLobby(Player player) {
        var gm = plugin.getGameManager();
        if (gm == null) return;
        var context = gm.getContextForPlayer(player.getUniqueId());
        if (context != null && context.getGameState().isGameActive()
                && context.getGameState().isAlive(player.getUniqueId())) {
            return;
        }
        if (gm.getBackupStore().has(player.getUniqueId())) {
            if (authMeLoginHooked) {
                return; // restored after they log in (see onAuthMeLogin)
            }
            // One tick later: teleports and inventory changes during the join event can be lost.
            restoreLater(player, 1L);
            return;
        }
        Location lobby = lobbyLocation(plugin);
        if (lobby == null || player.getWorld().equals(lobby.getWorld())) {
            return;
        }
        player.teleport(lobby);
    }

    private void restoreLater(Player player, long ticks) {
        plugin.getServer().getScheduler().runTaskLater(plugin, () -> {
            if (player.isOnline() && plugin.getGameManager().getBackupStore().restore(player)) {
                player.sendMessage("§aMatchbox: you're back where you were, with all your stuff.");
            }
        }, ticks);
    }

    private boolean authMeLoginHooked = false;

    /**
     * With AuthMe, a joining player is held at spawn until they log in, and then AuthMe teleports
     * them to where they quit (for someone who left mid-game: inside the game map). So the restore
     * waits for AuthMe's LoginEvent and runs a moment after AuthMe's own teleport. Hooked by
     * reflection so AuthMe stays optional.
     */
    @SuppressWarnings("unchecked")
    public void hookAuthMe() {
        org.bukkit.plugin.Plugin authMe = plugin.getServer().getPluginManager().getPlugin("AuthMe");
        if (authMe == null || !authMe.isEnabled()) return;
        try {
            Class<? extends org.bukkit.event.Event> loginEvent = (Class<? extends org.bukkit.event.Event>)
                Class.forName("fr.xephi.authme.events.LoginEvent", true, authMe.getClass().getClassLoader());
            java.lang.reflect.Method getPlayer = loginEvent.getMethod("getPlayer");
            plugin.getServer().getPluginManager().registerEvent(loginEvent, this, org.bukkit.event.EventPriority.MONITOR,
                (listener, event) -> {
                    if (!loginEvent.isInstance(event)) return;
                    try {
                        Player p = (Player) getPlayer.invoke(event);
                        if (p != null && plugin.getGameManager().getBackupStore().has(p.getUniqueId())
                                && plugin.getGameManager().getContextForPlayer(p.getUniqueId()) == null) {
                            restoreLater(p, 10L);
                        }
                    } catch (ReflectiveOperationException e) {
                        plugin.getLogger().warning("AuthMe login hook failed: " + e);
                    }
                }, plugin);
            authMeLoginHooked = true;
            plugin.getLogger().info("AuthMe found: survival state is restored after login.");
        } catch (ReflectiveOperationException | ClassCastException e) {
            plugin.getLogger().warning("AuthMe is installed but its LoginEvent wasn't found (" + e + "); restoring on join instead.");
        }
    }

    /** The lobby spawn (config "lobby", default the matchbox:lobby dimension), or null if not loaded. */
    public static Location lobbyLocation(Matchbox plugin) {
        ConfigurationSection c = plugin.getConfig().getConfigurationSection("lobby");
        if (c == null || !c.getBoolean("enabled", false)) {
            return null;
        }
        String worldKey = c.getString("world", "matchbox:lobby");
        NamespacedKey key = NamespacedKey.fromString(worldKey);
        World world = key != null ? Bukkit.getWorld(key) : null;
        if (world == null) world = Bukkit.getWorld(worldKey);
        if (world == null) {
            plugin.getLogger().warning("Lobby world '" + worldKey + "' isn't loaded; leaving joining players where they are.");
            return null;
        }
        return new Location(world,
            c != null ? c.getDouble("x", 93.5) : 93.5,
            c != null ? c.getDouble("y", 54.0) : 54.0,
            c != null ? c.getDouble("z", -83.5) : -83.5,
            c != null ? (float) c.getDouble("yaw", 0.0) : 0f,
            c != null ? (float) c.getDouble("pitch", 0.0) : 0f);
    }
}
