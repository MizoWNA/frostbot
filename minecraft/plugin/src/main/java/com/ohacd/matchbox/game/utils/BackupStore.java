package com.ohacd.matchbox.game.utils;

import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.UUID;
import java.util.logging.Level;

/**
 * Player backups kept on disk ({@code plugins/Matchbox/backups/<uuid>.yml}) so a player's
 * survival state survives a crash, restart or disconnect mid-game.
 *
 * <p>Rules: a backup is never overwritten while one is pending (the oldest one is the real
 * survival state, e.g. preview -> game keeps the pre-preview backup), and a file is deleted only
 * after it was successfully applied.</p>
 */
public class BackupStore {
    private final Plugin plugin;
    private final File dir;

    public BackupStore(Plugin plugin) {
        this.plugin = plugin;
        this.dir = new File(plugin.getDataFolder(), "backups");
    }

    private File file(UUID id) {
        return new File(dir, id + ".yml");
    }

    public boolean has(UUID id) {
        return id != null && file(id).isFile();
    }

    /**
     * Backs up the player unless a backup is already pending. Returns false only if writing
     * failed; then the player must not be taken into a game.
     */
    public boolean save(Player player) {
        if (has(player.getUniqueId())) {
            plugin.getLogger().info("Keeping existing backup for " + player.getName() + " (taken earlier, not yet restored)");
            return true;
        }
        try {
            if (!dir.isDirectory() && !dir.mkdirs()) {
                throw new IOException("can't create " + dir);
            }
            File target = file(player.getUniqueId());
            File tmp = new File(dir, player.getUniqueId() + ".yml.tmp");
            new PlayerBackup(player).toYaml().save(tmp);
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            return true;
        } catch (Exception e) {
            plugin.getLogger().log(Level.SEVERE, "Failed to back up " + player.getName() + "; keeping them out of the game", e);
            return false;
        }
    }

    /**
     * Restores and deletes the player's pending backup. Returns true if one was applied, false if
     * there was none or it couldn't be applied (the file is then kept for another try).
     */
    public boolean restore(Player player) {
        if (player == null || !player.isOnline()) return false;
        File f = file(player.getUniqueId());
        if (!f.isFile()) return false;
        try {
            PlayerBackup backup = PlayerBackup.fromYaml(YamlConfiguration.loadConfiguration(f));
            if (!backup.restore(player)) {
                plugin.getLogger().warning("Couldn't restore " + player.getName() + "'s backup yet; kept at " + f);
                return false;
            }
            Files.deleteIfExists(f.toPath());
            plugin.getLogger().info("Restored " + player.getName() + "'s survival state");
            return true;
        } catch (Exception e) {
            plugin.getLogger().log(Level.SEVERE, "Failed to restore " + player.getName() + "'s backup; kept at " + f, e);
            player.sendMessage("§cMatchbox couldn't give your stuff back automatically. It's saved; tell an admin.");
            return false;
        }
    }
}
