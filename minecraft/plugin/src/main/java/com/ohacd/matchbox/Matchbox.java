package com.ohacd.matchbox;

import com.ohacd.matchbox.command.MatchboxCommand;
import com.ohacd.matchbox.game.GameManager;
import com.ohacd.matchbox.game.chat.ChatListener;
import com.ohacd.matchbox.game.hologram.HologramManager;
import com.ohacd.matchbox.game.session.SessionManager;
import com.ohacd.matchbox.game.ability.AbilityEventListener;
import com.ohacd.matchbox.game.ability.AbilityManager;
import com.ohacd.matchbox.game.ability.MarkListener;
import com.ohacd.matchbox.game.ability.SparkSwapListener;
import com.ohacd.matchbox.game.utils.CheckProjectVersion;
import com.ohacd.matchbox.game.utils.Managers.NameTagManager;
import com.ohacd.matchbox.game.utils.ProjectStatus;
import com.ohacd.matchbox.game.utils.listeners.BlockInteractionProtectionListener;
import com.ohacd.matchbox.game.utils.listeners.DamageProtectionListener;
import com.ohacd.matchbox.game.utils.listeners.GameItemProtectionListener;
import com.ohacd.matchbox.game.utils.listeners.HitRevealListener;
import com.ohacd.matchbox.game.utils.listeners.PotBreakProtectionListener;
import com.ohacd.matchbox.game.utils.listeners.PlayerJoinListener;
import com.ohacd.matchbox.game.utils.listeners.PlayerQuitListener;
import com.ohacd.matchbox.game.utils.listeners.VoteItemListener;
import com.ohacd.matchbox.game.utils.listeners.VotePaperListener;
import com.ohacd.matchbox.game.nick.NickManager;
import com.ohacd.matchbox.game.sign.SignModeManager;
import com.ohacd.matchbox.game.sign.SignModeListener;

import org.bukkit.plugin.java.JavaPlugin;

import java.util.Set;

/**
 * Main plugin class for Matchbox - a social deduction game for Minecraft.
 * Supports parallel game sessions with up to 7 players each.
 */
public final class Matchbox extends JavaPlugin {
    // Project status, versioning and update name
    private static final ProjectStatus projectStatus = ProjectStatus.DEVELOPMENT; // Main toggle for project status
    private String updateName = "Community +";
    private String currentVersion;
    private CheckProjectVersion versionChecker;

    private static Matchbox instance;
    private HologramManager hologramManager;
    private GameManager gameManager;
    private SessionManager sessionManager;
    private AbilityManager abilityManager;
    private NickManager nickManager;
    private com.ohacd.matchbox.bridge.DiscordBridge discordBridge;
    private com.ohacd.matchbox.maps.MapRegistry mapRegistry;

    public com.ohacd.matchbox.maps.MapRegistry getMapRegistry() {
        return mapRegistry;
    }

    @Override
    public void onEnable() {
        instance = this;
        this.mapRegistry = new com.ohacd.matchbox.maps.MapRegistry(this);
        this.mapRegistry.load();
        this.hologramManager = new HologramManager(this);
        this.sessionManager = new SessionManager();
        this.gameManager = new GameManager(this, hologramManager, sessionManager);
        this.abilityManager = new AbilityManager(gameManager);
        this.versionChecker = new CheckProjectVersion(this);
        this.currentVersion = getInstance().getPluginMeta().getVersion();

        // Upstream's automatic "legacy global config -> world config" migration is off: with several maps
        // it would copy the classic map's spawns into every new map. Map data lives in maps/<id>.yml.

        // Initialise sign mode (inject into GameManager so it can use it)
        SignModeManager signModeManager = new SignModeManager(this);
        gameManager.setSignModeManager(signModeManager);

        // Initialise nick system (inject into GameManager so it can apply/restore nicks)
        // Nicknames are off: meetings happen in Discord voice, so everyone knows who's talking anyway.
        this.nickManager = null;

        getServer().getPluginManager().registerEvents(new ChatListener(gameManager), this);
        getServer().getPluginManager().registerEvents(
                new HitRevealListener(gameManager, hologramManager, gameManager.getInventoryManager()), this);
        getServer().getPluginManager().registerEvents(new GameItemProtectionListener(gameManager), this);
        getServer().getPluginManager().registerEvents(new DamageProtectionListener(gameManager), this);
        getServer().getPluginManager().registerEvents(new BlockInteractionProtectionListener(gameManager), this);
        getServer().getPluginManager().registerEvents(new PotBreakProtectionListener(gameManager), this);
        getServer().getPluginManager().registerEvents(new SignModeListener(gameManager, signModeManager), this);

        // Register abilities through a single event router
        // Marking: empty-hand right-click (Spark kills at round end, Medic protects).
        abilityManager.registerAbility(new MarkListener(gameManager));
        // Spark Swap: swap-hand key (F), cooldown from config.
        getServer().getPluginManager().registerEvents(
                new SparkSwapListener(this, gameManager, () -> gameManager.getConfigManager().getSwapCooldownSeconds()), this);
        getServer().getPluginManager().registerEvents(new AbilityEventListener(abilityManager), this);

        // Register voting listeners
        getServer().getPluginManager().registerEvents(new VoteItemListener(gameManager), this);
        getServer().getPluginManager().registerEvents(new VotePaperListener(gameManager), this);
        getServer().getPluginManager().registerEvents(new PlayerQuitListener(gameManager), this);
        
        // Register join listener for welcome messages
        PlayerJoinListener joinListener = new PlayerJoinListener(this, versionChecker);
        getServer().getPluginManager().registerEvents(joinListener, this);
        // AuthMe loads before us (softdepend), so its classes are available now.
        joinListener.hookAuthMe();
        getServer().getPluginManager().registerEvents(
                new com.ohacd.matchbox.game.utils.listeners.MapWorldListener(this), this);

        // After a reload (or anything that left a backup behind), give online players their
        // survival state back now; offline ones get it when they next join.
        getServer().getScheduler().runTask(this, () -> {
            for (org.bukkit.entity.Player p : getServer().getOnlinePlayers()) {
                if (gameManager.getContextForPlayer(p.getUniqueId()) == null) {
                    gameManager.getBackupStore().restore(p);
                }
            }
        });

        // Register command handler
        MatchboxCommand commandHandler = new MatchboxCommand(this, sessionManager, gameManager, nickManager);
        org.bukkit.command.PluginCommand mbCommand = getCommand("matchbox");
        if (mbCommand == null) {
            getLogger().severe("`matchbox` command is not defined in plugin.yml — commands and tab-completion will not work.");
        } else {
            mbCommand.setExecutor(commandHandler);
            mbCommand.setTabCompleter(commandHandler);
        }

        // Discord (Frostbot) bridge: voice mutes, linking, admin commands. Off without bridge.properties.
        this.discordBridge = com.ohacd.matchbox.bridge.DiscordBridge.load(this, gameManager);
        if (discordBridge != null) {
            discordBridge.start();
        }

        getLogger().info("Matchbox v" + currentVersion + " enabled");
    }

    @Override
    public void onDisable() {
        getLogger().info("Disabling Matchbox plugin...");

        // End all active games first (this cancels all tasks)
        if (gameManager != null) {
            try {
                Set<String> activeSessions = gameManager.getActiveSessionNames();
                getLogger().info("Ending " + activeSessions.size() + " active game session(s)...");
                for (String sessionName : activeSessions) {
                    try {
                        gameManager.endGame(sessionName);
                    } catch (Exception e) {
                        getLogger().warning("Error ending session " + sessionName + ": " + e.getMessage());
                    }
                }

                gameManager.emergencyCleanup();
            } catch (Exception e) {
                getLogger().severe("Error during plugin shutdown cleanup: " + e.getMessage());
                e.printStackTrace();
            }
        }

        // After games are ended, so the bridge tells the bot every game is over (unmutes).
        if (discordBridge != null) {
            discordBridge.stop();
        }

        if (hologramManager != null) {
            hologramManager.clearAll();
        }

        getLogger().info("Restoring all nametags...");
        NameTagManager.restoreAllNameTags();

        // Ensure no outstanding tasks continue after disable.
        getServer().getScheduler().cancelTasks(this);

        // Flush any pending nick saves synchronously now that the async scheduler
        // is no longer available.
        try {
            if (nickManager != null) {
                nickManager.flushSync();
            }
        } catch (Exception e) {
            getLogger().warning("Failed to flush nicks on disable: " + e.getMessage());
        }

        getLogger().info("Matchbox disabled");
        instance = null;
    }

    public static Matchbox getInstance() {
        return instance;
    }

    public HologramManager getHologramManager() {
        return hologramManager;
    }

    /** The Discord bridge, or null when it isn't configured. */
    public com.ohacd.matchbox.bridge.DiscordBridge getDiscordBridge() {
        return discordBridge;
    }

    public GameManager getGameManager() {
        return gameManager;
    }

    public SessionManager getSessionManager() {
        return sessionManager;
    }

    public AbilityManager getAbilityManager() {
        return abilityManager;
    }

    public String getCurrentVersion() { return currentVersion; }

    public String getProjectStatus() { return projectStatus.getDisplayName();}

    public String getUpdateName() { return updateName; }
}
