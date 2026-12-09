package com.ohacd.matchbox.game.utils;

import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.potion.PotionEffect;

import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.UUID;

/**
 * A snapshot of a player's survival (SMP) state, taken before a game or map preview and put
 * back afterwards: inventory, location, game mode, health, hunger, XP, potion
 * effects, fire/air and flight. Serialisable to YAML so it survives crashes and restarts
 * (see {@link BackupStore}).
 */
public class PlayerBackup {
    private final UUID playerId;
    private final String playerName;
    private final long createdAt;
    private final ItemStack[] inventoryContents;
    private final String worldKey;
    private final double x, y, z;
    private final float yaw, pitch;
    private final GameMode gameMode;
    private final double health;
    private final int foodLevel;
    private final float saturation;
    private final float exhaustion;
    private final int level;
    private final float exp;
    private final int totalExperience;
    private final int fireTicks;
    private final int remainingAir;
    private final float fallDistance;
    private final boolean allowFlight;
    private final boolean flying;
    private final List<PotionEffect> effects;

    public PlayerBackup(Player player) {
        if (player == null) {
            throw new IllegalArgumentException("Player cannot be null");
        }
        Location loc = player.getLocation();
        if (loc.getWorld() == null) {
            throw new IllegalStateException("Player location or world is null");
        }
        this.playerId = player.getUniqueId();
        this.playerName = player.getName();
        this.createdAt = System.currentTimeMillis();
        this.inventoryContents = cloneItems(player.getInventory().getContents());
        this.worldKey = loc.getWorld().getKey().toString();
        this.x = loc.getX();
        this.y = loc.getY();
        this.z = loc.getZ();
        this.yaw = loc.getYaw();
        this.pitch = loc.getPitch();
        this.gameMode = player.getGameMode() != null ? player.getGameMode() : GameMode.SURVIVAL;
        this.health = player.getHealth();
        this.foodLevel = player.getFoodLevel();
        this.saturation = player.getSaturation();
        this.exhaustion = player.getExhaustion();
        this.level = player.getLevel();
        this.exp = player.getExp();
        this.totalExperience = player.getTotalExperience();
        this.fireTicks = player.getFireTicks();
        this.remainingAir = player.getRemainingAir();
        this.fallDistance = player.getFallDistance();
        this.allowFlight = player.getAllowFlight();
        this.flying = player.isFlying();
        this.effects = new ArrayList<>(player.getActivePotionEffects());
    }

    private PlayerBackup(YamlConfiguration y) {
        this.playerId = UUID.fromString(y.getString("uuid"));
        this.playerName = y.getString("name", "?");
        this.createdAt = y.getLong("created", 0L);
        this.inventoryContents = decodeItems(y.getString("inventory"));
        this.worldKey = y.getString("location.world");
        this.x = y.getDouble("location.x");
        this.y = y.getDouble("location.y");
        this.z = y.getDouble("location.z");
        this.yaw = (float) y.getDouble("location.yaw");
        this.pitch = (float) y.getDouble("location.pitch");
        this.gameMode = GameMode.valueOf(y.getString("gamemode", "SURVIVAL"));
        this.health = y.getDouble("health", 20.0);
        this.foodLevel = y.getInt("food", 20);
        this.saturation = (float) y.getDouble("saturation", 5.0);
        this.exhaustion = (float) y.getDouble("exhaustion", 0.0);
        this.level = y.getInt("level", 0);
        this.exp = (float) y.getDouble("exp", 0.0);
        this.totalExperience = y.getInt("total-exp", 0);
        this.fireTicks = y.getInt("fire-ticks", 0);
        this.remainingAir = y.getInt("air", 300);
        this.fallDistance = (float) y.getDouble("fall-distance", 0.0);
        this.allowFlight = y.getBoolean("allow-flight", false);
        this.flying = y.getBoolean("flying", false);
        List<PotionEffect> list = new ArrayList<>();
        for (Object o : y.getList("effects", List.of())) {
            if (o instanceof PotionEffect e) list.add(e);
        }
        this.effects = list;
    }

    public YamlConfiguration toYaml() {
        YamlConfiguration y = new YamlConfiguration();
        y.options().setHeader(List.of(
            "Matchbox backup of " + playerName + "'s survival state, taken before a game or map preview.",
            "Restored automatically when the game ends or they rejoin. Delete only if you're sure it's stale."));
        y.set("uuid", playerId.toString());
        y.set("name", playerName);
        y.set("created", createdAt);
        y.set("inventory", encodeItems(inventoryContents));
        y.set("location.world", worldKey);
        y.set("location.x", x);
        y.set("location.y", this.y);
        y.set("location.z", z);
        y.set("location.yaw", yaw);
        y.set("location.pitch", pitch);
        y.set("gamemode", gameMode.name());
        y.set("health", health);
        y.set("food", foodLevel);
        y.set("saturation", saturation);
        y.set("exhaustion", exhaustion);
        y.set("level", level);
        y.set("exp", exp);
        y.set("total-exp", totalExperience);
        y.set("fire-ticks", fireTicks);
        y.set("air", remainingAir);
        y.set("fall-distance", fallDistance);
        y.set("allow-flight", allowFlight);
        y.set("flying", flying);
        y.set("effects", effects);
        return y;
    }

    public static PlayerBackup fromYaml(YamlConfiguration y) {
        return new PlayerBackup(y);
    }

    /** Where the player stood when the backup was taken, or null if that world isn't loaded. */
    public Location location() {
        NamespacedKey key = worldKey != null ? NamespacedKey.fromString(worldKey) : null;
        World world = key != null ? Bukkit.getWorld(key) : null;
        if (world == null && worldKey != null) world = Bukkit.getWorld(worldKey);
        return world != null ? new Location(world, x, y, z, yaw, pitch) : null;
    }

    /**
     * Puts the player back exactly as backed up. Returns false (and changes as little as
     * possible) if the player is offline or the backup belongs to someone else.
     */
    public boolean restore(Player player) {
        if (player == null || !player.isOnline() || !player.getUniqueId().equals(playerId)) {
            return false;
        }
        Location loc = location();
        if (loc == null) {
            loc = player.getRespawnLocation() != null ? player.getRespawnLocation()
                : Bukkit.getWorlds().get(0).getSpawnLocation();
        }
        // Teleport first: leaving the map world before items reappear means nothing can be
        // dropped or lost there.
        player.leaveVehicle();
        player.teleport(loc);
        player.getInventory().setContents(cloneItems(inventoryContents));
        player.updateInventory();
        player.setGameMode(gameMode);
        double maxHealth = maxHealth(player);
        player.setHealth(Math.max(0.5, Math.min(health, maxHealth)));
        player.setFoodLevel(Math.max(0, Math.min(foodLevel, 20)));
        player.setSaturation(Math.max(0, saturation));
        player.setExhaustion(Math.max(0, exhaustion));
        player.setTotalExperience(Math.max(0, totalExperience));
        player.setLevel(Math.max(0, level));
        player.setExp(Math.max(0, Math.min(exp, 1.0f)));
        player.clearActivePotionEffects();
        player.addPotionEffects(effects);
        player.setFireTicks(fireTicks);
        player.setRemainingAir(remainingAir);
        player.setFallDistance(fallDistance);
        player.setAllowFlight(allowFlight || gameMode == GameMode.CREATIVE || gameMode == GameMode.SPECTATOR);
        if (player.getAllowFlight()) player.setFlying(flying);
        return true;
    }

    /** Clean slate for a game: empty inventory, no effects, full health and hunger, no fire. */
    public static void resetForGame(Player player) {
        player.getInventory().clear();
        player.clearActivePotionEffects();
        player.setFireTicks(0);
        player.setFallDistance(0);
        player.setRemainingAir(player.getMaximumAir());
        player.setHealth(maxHealth(player));
        player.setFoodLevel(20);
        player.setSaturation(20f);
        player.setExhaustion(0f);
        player.setLevel(0);
        player.setExp(0f);
        player.setFlying(false);
        player.setAllowFlight(false);
        player.updateInventory();
    }

    @SuppressWarnings("deprecation") // same as the MAX_HEALTH attribute value
    private static double maxHealth(Player player) {
        double max = player.getMaxHealth();
        return max > 0 ? max : 20.0;
    }

    public UUID getPlayerId() {
        return playerId;
    }

    public String getPlayerName() {
        return playerName;
    }

    private static ItemStack[] cloneItems(ItemStack[] items) {
        if (items == null) return new ItemStack[0];
        ItemStack[] out = new ItemStack[items.length];
        for (int i = 0; i < items.length; i++) {
            out[i] = items[i] != null ? items[i].clone() : null;
        }
        return out;
    }

    private static String encodeItems(ItemStack[] items) {
        ItemStack[] safe = new ItemStack[items.length];
        for (int i = 0; i < items.length; i++) {
            safe[i] = items[i] != null ? items[i] : ItemStack.empty();
        }
        return Base64.getEncoder().encodeToString(ItemStack.serializeItemsAsBytes(safe));
    }

    private static ItemStack[] decodeItems(String data) {
        if (data == null || data.isEmpty()) return new ItemStack[0];
        return ItemStack.deserializeItemsFromBytes(Base64.getDecoder().decode(data));
    }
}
