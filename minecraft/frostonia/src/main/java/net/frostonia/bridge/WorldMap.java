package net.frostonia.bridge;

import org.bukkit.Bukkit;
import org.bukkit.Chunk;
import org.bukkit.ChunkSnapshot;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.WorldBorder;
import org.bukkit.block.data.BlockData;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.persistence.PersistentDataType;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.sql.PreparedStatement;
import java.util.UUID;

/**
 * Feeds the bot's maps. {@code /frostmap [size]} (admins) samples the whole world once, one column
 * per map pixel, and saves a shaded terrain picture to {@code frostbot.mc_worldmap}. Players' homes
 * are copied to {@code frostbot.mc_homes} whenever they set one or join.
 */
final class WorldMap implements CommandExecutor, Listener {
    private static final int MAX_IN_FLIGHT = 8;

    private final Frostonia plugin;
    private final Bridge bridge;
    private final NamespacedKey homeKey;
    private boolean running;

    WorldMap(Frostonia plugin, Bridge bridge) {
        this.plugin = plugin;
        this.bridge = bridge;
        this.homeKey = new NamespacedKey(plugin, "home");
    }

    // ---------- homes ----------

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent e) {
        publishHome(e.getPlayer());
    }

    void publishHome(Player p) {
        String raw = p.getPersistentDataContainer().get(homeKey, PersistentDataType.STRING);
        if (raw == null) return;
        try {
            String[] f = raw.split(";");
            World w = Bukkit.getWorld(UUID.fromString(f[0]));
            if (w == null) return;
            double x = Double.parseDouble(f[1]), y = Double.parseDouble(f[2]), z = Double.parseDouble(f[3]);
            String uuid = p.getUniqueId().toString(), name = p.getName(), world = w.getName();
            bridge.submit(c -> {
                try (PreparedStatement ps = c.prepareStatement(
                    "insert into frostbot.mc_homes (mc_uuid, mc_name, world, x, y, z, updated_at) values (?, ?, ?, ?, ?, ?, now()) "
                        + "on conflict (mc_uuid) do update set mc_name = excluded.mc_name, world = excluded.world, x = excluded.x, "
                        + "y = excluded.y, z = excluded.z, updated_at = now()")) {
                    ps.setString(1, uuid);
                    ps.setString(2, name);
                    ps.setString(3, world);
                    ps.setDouble(4, x);
                    ps.setDouble(5, y);
                    ps.setDouble(6, z);
                    ps.executeUpdate();
                }
            });
        } catch (RuntimeException ignored) { // malformed home: nothing to publish
        }
    }

    // ---------- terrain ----------

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (running) {
            sender.sendMessage("A map is already being made.");
            return true;
        }
        int n = 512;
        if (args.length > 0) {
            try {
                n = Math.max(128, Math.min(1024, Integer.parseInt(args[0])));
            } catch (NumberFormatException e) {
                sender.sendMessage("Usage: /frostmap [pixels 128-1024]");
                return true;
            }
        }
        World world = Bukkit.getWorlds().get(0);
        WorldBorder border = world.getWorldBorder();
        Job job = new Job(sender, world, border.getCenter().getX(), border.getCenter().getZ(), border.getSize(), n);
        running = true;
        sender.sendMessage("Mapping " + world.getName() + " (" + (int) border.getSize() + " blocks wide) into " + n + "x" + n
            + " pixels. It loads each spot from disk a few at a time, so it takes a while. I'll say when it's done.");
        job.start();
        return true;
    }

    private final class Job {
        final CommandSender sender;
        final World world;
        final double cx, cz, size;
        final int n;
        final int[] rgb;
        final short[] height;
        final boolean[] seen;
        int next, inFlight, done, lastPct;

        Job(CommandSender sender, World world, double cx, double cz, double size, int n) {
            this.sender = sender;
            this.world = world;
            this.cx = cx;
            this.cz = cz;
            this.size = size;
            this.n = n;
            this.rgb = new int[n * n];
            this.height = new short[n * n];
            this.seen = new boolean[n * n];
        }

        void start() {
            Bukkit.getScheduler().runTaskTimer(plugin, task -> {
                while (inFlight < MAX_IN_FLIGHT && next < n * n) launch(next++);
                if (done >= n * n) {
                    task.cancel();
                    finish();
                }
            }, 1L, 1L);
        }

        void launch(int i) {
            int px = i % n, pz = i / n;
            int bx = (int) Math.floor(cx - size / 2 + (px + 0.5) * size / n);
            int bz = (int) Math.floor(cz - size / 2 + (pz + 0.5) * size / n);
            inFlight++;
            world.getChunkAtAsync(Math.floorDiv(bx, 16), Math.floorDiv(bz, 16), false).whenComplete((chunk, err) ->
                Bukkit.getScheduler().runTask(plugin, () -> {
                    try {
                        if (chunk != null && err == null) sample(i, chunk, Math.floorMod(bx, 16), Math.floorMod(bz, 16));
                    } catch (RuntimeException ignored) { // unreadable column stays blank
                    }
                    inFlight--;
                    done++;
                    int pct = done * 100 / (n * n);
                    if (pct >= lastPct + 10) {
                        lastPct = pct;
                        sender.sendMessage("Map " + pct + "%");
                    }
                }));
        }

        void sample(int i, Chunk chunk, int x, int z) {
            ChunkSnapshot s = chunk.getChunkSnapshot(true, false, false);
            int y = s.getHighestBlockYAt(x, z);
            Material top = s.getBlockType(x, y, z);
            int color;
            if (top == Material.WATER) {
                int floor = y;
                while (floor > world.getMinHeight() && s.getBlockType(x, floor, z) == Material.WATER) floor--;
                float t = Math.min(1f, (y - floor) / 40f);
                color = mix(0x4a74d6, 0x14286e, t);
            } else {
                BlockData d = s.getBlockData(x, y, z);
                org.bukkit.Color c = d.getMapColor();
                color = (c.getRed() << 16) | (c.getGreen() << 8) | c.getBlue();
            }
            rgb[i] = color;
            height[i] = (short) y;
            seen[i] = true;
        }

        void finish() {
            BufferedImage img = new BufferedImage(n, n, BufferedImage.TYPE_INT_ARGB);
            for (int z = 0; z < n; z++) {
                for (int x = 0; x < n; x++) {
                    int i = z * n + x;
                    if (!seen[i]) {
                        img.setRGB(x, z, 0x00000000);
                        continue;
                    }
                    int c = rgb[i];
                    boolean water = height[i] <= world.getSeaLevel() && (c & 0xff) > ((c >> 16) & 0xff) + 30;
                    if (!water) {
                        // Light from the north-west, plus a little extra brightness with height.
                        int h = height[i], nw = (x > 0 && z > 0 && seen[i - n - 1]) ? height[i - n - 1] : h;
                        float shade = 1f + Math.max(-0.4f, Math.min(0.4f, (h - nw) * 0.012f));
                        shade *= 0.88f + Math.max(0f, Math.min(0.28f, (h - 63) / 220f));
                        c = scale(c, shade);
                    }
                    img.setRGB(x, z, 0xff000000 | c);
                }
            }
            byte[] png;
            try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                ImageIO.write(img, "png", out);
                png = out.toByteArray();
            } catch (Exception e) {
                sender.sendMessage("Couldn't make the picture: " + e.getMessage());
                running = false;
                return;
            }
            String id = world.getName();
            bridge.submit(c -> {
                try (PreparedStatement ps = c.prepareStatement(
                    "insert into frostbot.mc_worldmap (id, cx, cz, size, w, h, png, updated_at) values (?, ?, ?, ?, ?, ?, ?, now()) "
                        + "on conflict (id) do update set cx = excluded.cx, cz = excluded.cz, size = excluded.size, w = excluded.w, "
                        + "h = excluded.h, png = excluded.png, updated_at = now()")) {
                    ps.setString(1, id);
                    ps.setDouble(2, cx);
                    ps.setDouble(3, cz);
                    ps.setDouble(4, size);
                    ps.setInt(5, n);
                    ps.setInt(6, n);
                    ps.setBytes(7, png);
                    ps.executeUpdate();
                }
            });
            sender.sendMessage("Map done (" + png.length / 1024 + " KB). Try `frst map` in Discord.");
            running = false;
        }
    }

    private static int mix(int a, int b, float t) {
        int r = (int) (((a >> 16) & 255) * (1 - t) + ((b >> 16) & 255) * t);
        int g = (int) (((a >> 8) & 255) * (1 - t) + ((b >> 8) & 255) * t);
        int bl = (int) ((a & 255) * (1 - t) + (b & 255) * t);
        return (r << 16) | (g << 8) | bl;
    }

    private static int scale(int c, float f) {
        int r = Math.min(255, Math.max(0, (int) (((c >> 16) & 255) * f)));
        int g = Math.min(255, Math.max(0, (int) (((c >> 8) & 255) * f)));
        int b = Math.min(255, Math.max(0, (int) ((c & 255) * f)));
        return (r << 16) | (g << 8) | b;
    }
}
