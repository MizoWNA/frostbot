package com.ohacd.matchbox.maps;

import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.FileConfiguration;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.plugin.Plugin;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * The server's playable maps, shared by every minigame (plugins/Matchbox/maps.yml).
 *
 * <p>Each map is a dimension of the server world (e.g. {@code maps:classic} for the classic
 * Matchbox map, {@code maps:skeld} added by the {@code matchbox_maps} datapack). A map lists the
 * games that may use it and a preview point. Game-specific data (Matchbox spawn points and meeting
 * seats) lives in {@code plugins/Matchbox/maps/<id>.yml}, keyed by map id, not in the world folder:
 * every dimension shares one world folder.</p>
 */
public final class MapRegistry {

    /** A playable map. {@code preview} is {x, y, z, yaw, pitch} or null (then the world spawn). */
    public record GameMap(String id, String name, String worldKey, List<String> games, double[] preview) {
        public World world() {
            NamespacedKey key = NamespacedKey.fromString(worldKey);
            World world = key != null ? Bukkit.getWorld(key) : null;
            return world != null ? world : Bukkit.getWorld(worldKey);
        }

        public boolean supports(String game) {
            return games.isEmpty() || games.contains(game.toLowerCase(Locale.ROOT));
        }

        public Location previewLocation() {
            World world = world();
            if (world == null) return null;
            if (preview == null) return world.getSpawnLocation();
            return new Location(world, preview[0], preview[1], preview[2], (float) preview[3], (float) preview[4]);
        }
    }

    private static MapRegistry instance;

    private final Plugin plugin;
    private final File file;
    private final Map<String, GameMap> maps = new LinkedHashMap<>();
    private final Map<String, String> defaults = new LinkedHashMap<>();

    public MapRegistry(Plugin plugin) {
        this.plugin = plugin;
        this.file = new File(plugin.getDataFolder(), "maps.yml");
        instance = this;
    }

    public static MapRegistry get() {
        return instance;
    }

    public void load() {
        if (!file.exists()) writeDefaults();
        FileConfiguration yml = YamlConfiguration.loadConfiguration(file);
        maps.clear();
        defaults.clear();
        ConfigurationSection section = yml.getConfigurationSection("maps");
        if (section != null) {
            for (String id : section.getKeys(false)) {
                ConfigurationSection m = section.getConfigurationSection(id);
                if (m == null) continue;
                double[] preview = null;
                List<Double> p = m.getDoubleList("preview");
                if (p.size() >= 3) {
                    preview = new double[] {p.get(0), p.get(1), p.get(2), p.size() > 3 ? p.get(3) : 0, p.size() > 4 ? p.get(4) : 0};
                }
                List<String> games = new ArrayList<>();
                for (String g : m.getStringList("games")) games.add(g.toLowerCase(Locale.ROOT));
                String key = id.toLowerCase(Locale.ROOT);
                maps.put(key, new GameMap(key, m.getString("name", id), m.getString("world", "minecraft:overworld"), games, preview));
            }
        }
        ConfigurationSection d = yml.getConfigurationSection("default-map");
        if (d != null) {
            for (String game : d.getKeys(false)) defaults.put(game.toLowerCase(Locale.ROOT), d.getString(game, "").toLowerCase(Locale.ROOT));
        }
        migrateClassicFromGlobalConfig();
        plugin.getLogger().info("Maps: " + String.join(", ", maps.keySet()));
    }

    public GameMap map(String id) {
        return id == null ? null : maps.get(id.toLowerCase(Locale.ROOT));
    }

    public Collection<GameMap> all() {
        return maps.values();
    }

    public List<GameMap> forGame(String game) {
        List<GameMap> result = new ArrayList<>();
        for (GameMap m : maps.values()) if (m.supports(game)) result.add(m);
        return result;
    }

    /** The map a game uses when none is chosen. */
    public GameMap defaultFor(String game) {
        GameMap m = map(defaults.get(game.toLowerCase(Locale.ROOT)));
        if (m != null) return m;
        List<GameMap> options = forGame(game);
        return options.isEmpty() ? null : options.get(0);
    }

    /** The registered map living in this world/dimension, or null. */
    public GameMap forWorld(World world) {
        if (world == null) return null;
        String key = world.getKey().toString();
        for (GameMap m : maps.values()) {
            if (m.worldKey().equalsIgnoreCase(key) || m.worldKey().equalsIgnoreCase(world.getName())) return m;
        }
        return null;
    }

    /** File holding a map's game data (spawns, seats). Unregistered worlds get their own file by key. */
    public File dataFile(World world) {
        GameMap m = forWorld(world);
        String id = m != null ? m.id() : world.getKey().toString().replace(':', '_');
        return new File(new File(plugin.getDataFolder(), "maps"), id + ".yml");
    }

    private void writeDefaults() {
        YamlConfiguration yml = new YamlConfiguration();
        yml.options().setHeader(List.of(
            "Playable maps, shared by every minigame on the server.",
            "world: the dimension the map lives in (datapack dimensions, e.g. maps:skeld).",
            "games: which games may use it (empty = all). preview: x, y, z, yaw, pitch for /matchbox map preview.",
            "Game data (Matchbox spawns + meeting seats) is in maps/<id>.yml; set it in the map with /matchbox setup."));
        yml.set("maps.classic.name", "Classic Matchbox");
        yml.set("maps.classic.world", "maps:classic");
        yml.set("maps.classic.games", List.of("matchbox"));
        yml.set("maps.classic.preview", List.of(-176.5, -24.0, 219.5, 0.0, 0.0));
        yml.set("maps.skeld.name", "The Skeld");
        yml.set("maps.skeld.world", "maps:skeld");
        yml.set("maps.skeld.games", List.of("matchbox"));
        yml.set("maps.skeld.preview", List.of(8.5, -60.0, 8.5, 0.0, 0.0));
        yml.set("default-map.matchbox", "classic");
        try {
            file.getParentFile().mkdirs();
            yml.save(file);
        } catch (IOException e) {
            plugin.getLogger().severe("Couldn't write maps.yml: " + e.getMessage());
        }
    }

    /** One-time: the classic map's spawns/seats used to live in config.yml; copy them to maps/classic.yml. */
    private void migrateClassicFromGlobalConfig() {
        GameMap classic = map("classic");
        File target = new File(new File(plugin.getDataFolder(), "maps"), "classic.yml");
        if (classic == null || target.exists()) return;
        FileConfiguration global = YamlConfiguration.loadConfiguration(new File(plugin.getDataFolder(), "config.yml"));
        YamlConfiguration out = new YamlConfiguration();
        for (String path : List.of("session.spawn-locations", "discussion.seat-locations", "discussion.seat-spawns")) {
            if (global.contains(path)) out.set(path, global.get(path));
        }
        try {
            target.getParentFile().mkdirs();
            out.save(target);
            plugin.getLogger().info("Copied the classic map's spawns and seats from config.yml to maps/classic.yml");
        } catch (IOException e) {
            plugin.getLogger().severe("Couldn't write maps/classic.yml: " + e.getMessage());
        }
    }
}
