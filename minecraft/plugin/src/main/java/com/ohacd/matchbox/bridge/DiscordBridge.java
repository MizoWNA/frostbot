package com.ohacd.matchbox.bridge;

import com.ohacd.matchbox.game.GameManager;
import com.ohacd.matchbox.game.SessionGameContext;
import com.ohacd.matchbox.game.state.GameState;
import com.ohacd.matchbox.game.utils.GamePhase;
import net.kyori.adventure.text.serializer.legacy.LegacyComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;
import org.bukkit.scheduler.BukkitTask;
import org.postgresql.PGConnection;

import java.io.File;
import java.io.FileReader;
import java.io.IOException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/**
 * Link to Frostbot (the Discord bot) through its Supabase Postgres database. Neither side
 * needs an inbound port: the server sits behind a playit.gg tunnel and the bot on a host
 * with outbound access only.
 *
 * <ul>
 *   <li><b>Game state → bot:</b> each running game's phase and alive/dead players are
 *       upserted into {@code frostbot.mc_games}; the bot mutes the Matchbox voice channel
 *       from it. It's state, not events, so either side can restart and catch up.</li>
 *   <li><b>Commands ← bot:</b> admins run {@code frst mc start test} in Discord; the bot
 *       inserts into {@code frostbot.mc_commands}, this runs it as console and writes the
 *       output back. Only {@code matchbox create|start|forcestart|stop|skip <name>} {@code matchbox create <name> <map>}, {@code matchbox map [lobby map]} and {@code matchbox timer [name time]}.</li>
 *   <li><b>Linking</b> is the Frostonia plugin's {@code /link}; the links (in
 *       {@code frostbot.mc_links}) are read by the bot, which matches players to members.</li>
 * </ul>
 *
 * Configured by {@code plugins/Matchbox/bridge.properties} (written by Frostbot's
 * {@code scripts/mc-role.js}, restricted database login). Without it the bridge is off.
 * All database work happens on one background thread; game state is read on the main thread.
 */
public final class DiscordBridge {
    private static final Pattern ALLOWED_COMMAND =
        Pattern.compile("^matchbox ((create|start|forcestart|stop|skip) [A-Za-z0-9_-]{1,32}|create [A-Za-z0-9_-]{1,32} [a-z0-9_-]{1,32}|map|map [A-Za-z0-9_-]{1,32} [a-z0-9_-]{1,32}|timer|timer [a-z-]{1,16} [0-9ms]{1,8})$");
    /** Commands queued longer ago than this are refused (e.g. queued while the server was down). */
    private static final int COMMAND_MAX_AGE_SECONDS = 15;

    /** A unit of database work for the bridge thread. */
    private interface DbTask {
        void run(Connection connection) throws SQLException;

        /** Called when the task fails for a reason other than a lost connection. */
        default void failed(SQLException e) {
        }
    }

    private final Plugin plugin;
    private final GameManager games;
    private final Properties config;
    private final BlockingQueue<DbTask> writes = new LinkedBlockingQueue<>();
    /** session -> last published state signature. Main thread only. */
    private final Map<String, String> published = new HashMap<>();
    private int heartbeatCycles;

    private volatile boolean running;
    private volatile boolean connected;
    private Thread worker;
    private BukkitTask stateTask;

    private DiscordBridge(Plugin plugin, GameManager games, Properties config) {
        this.plugin = plugin;
        this.games = games;
        this.config = config;
    }

    /** Loads bridge.properties; returns null (bridge off) when it's missing or disabled. */
    public static DiscordBridge load(Plugin plugin, GameManager games) {
        File file = new File(plugin.getDataFolder(), "bridge.properties");
        if (!file.isFile()) {
            plugin.getLogger().info("[Discord] No bridge.properties; Discord voice control is off.");
            return null;
        }
        Properties props = new Properties();
        try (FileReader reader = new FileReader(file)) {
            props.load(reader);
        } catch (IOException e) {
            plugin.getLogger().warning("[Discord] Couldn't read bridge.properties: " + e.getMessage());
            return null;
        }
        if (!Boolean.parseBoolean(props.getProperty("enabled", "false"))) {
            plugin.getLogger().info("[Discord] Bridge disabled in bridge.properties.");
            return null;
        }
        for (String key : List.of("jdbc-url", "user", "password")) {
            if (props.getProperty(key, "").isBlank()) {
                plugin.getLogger().warning("[Discord] bridge.properties is missing '" + key + "'; bridge off.");
                return null;
            }
        }
        return new DiscordBridge(plugin, games, props);
    }

    public String discordPrefix() {
        return config.getProperty("discord-prefix", "frst");
    }

    public boolean isConnected() {
        return connected;
    }

    public void start() {
        running = true;
        // No game is running right after a (re)start; if the server died mid-game, release its mutes.
        writes.add(c -> {
            try (Statement st = c.createStatement()) {
                st.executeUpdate("update frostbot.mc_games set phase = 'ended', updated_at = now() where phase <> 'ended'");
            }
        });
        worker = new Thread(this::loop, "Matchbox-DiscordBridge");
        worker.setDaemon(true);
        worker.start();
        stateTask = Bukkit.getScheduler().runTaskTimer(plugin, this::publishState, 20L, 10L);
    }

    /** Publishes "ended" for every game it announced, then shuts the worker down (waits up to 3s). */
    public void stop() {
        if (stateTask != null) stateTask.cancel();
        for (String session : new ArrayList<>(published.keySet())) {
            enqueueGame(session, "ended", Set.of(), Set.of());
        }
        published.clear();
        running = false;
        if (worker != null) {
            try {
                worker.join(3000);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
    }

    // ---------------------------------------------------------------- game state

    /** Main thread, every half second: publish any game whose phase or alive/dead set changed. */
    private void publishState() {
        // Heartbeat: re-publish every 30s even without changes. If the server dies without
        // shutting down cleanly, the bot sees the game go stale and unmutes everyone.
        if (++heartbeatCycles >= 60) {
            heartbeatCycles = 0;
            published.replaceAll((session, signature) -> "");
        }
        Set<String> live = new HashSet<>();
        for (String session : games.getActiveSessionNames()) {
            SessionGameContext context = games.getContext(session);
            if (context == null || !context.getGameState().isGameActive()) continue;
            live.add(session);

            GameState state = context.getGameState();
            GamePhase phase = context.getPhaseManager().getCurrentPhase();
            String voicePhase = (phase == GamePhase.DISCUSSION || phase == GamePhase.VOTING) ? "meeting" : "play";
            Set<UUID> alive = state.getAlivePlayerIds();
            Set<UUID> dead = state.getAllParticipatingPlayerIds();
            dead.removeAll(alive);

            String signature = voicePhase + new TreeSet<>(alive) + new TreeSet<>(dead);
            if (!signature.equals(published.get(session))) {
                published.put(session, signature);
                enqueueGame(session, voicePhase, alive, dead);
            }
        }
        for (String session : new ArrayList<>(published.keySet())) {
            if (!live.contains(session)) {
                published.remove(session);
                enqueueGame(session, "ended", Set.of(), Set.of());
            }
        }
    }

    private void enqueueGame(String session, String phase, Set<UUID> alive, Set<UUID> dead) {
        String[] aliveIds = alive.stream().map(UUID::toString).toArray(String[]::new);
        String[] deadIds = dead.stream().map(UUID::toString).toArray(String[]::new);
        writes.add(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                "insert into frostbot.mc_games (session, phase, alive, dead, updated_at) values (?, ?, ?, ?, now()) "
                    + "on conflict (session) do update set phase = excluded.phase, alive = excluded.alive, "
                    + "dead = excluded.dead, updated_at = now()")) {
                ps.setString(1, session);
                ps.setString(2, phase);
                ps.setArray(3, c.createArrayOf("text", aliveIds));
                ps.setArray(4, c.createArrayOf("text", deadIds));
                ps.executeUpdate();
            }
        });
    }

    // ---------------------------------------------------------------- worker

    private void loop() {
        Connection connection = null;
        long backoffMs = 1000;
        boolean warned = false;
        int idleTicks = 0;
        while (running || (!writes.isEmpty() && connection != null)) {
            try {
                if (connection == null) {
                    connection = connect();
                    connected = true;
                    if (warned) plugin.getLogger().info("[Discord] Reconnected to the bridge database.");
                    else plugin.getLogger().info("[Discord] Connected; Discord voice control and linking are on.");
                    warned = false;
                    backoffMs = 1000;
                    processCommands(connection);
                }
                drainWrites(connection);
                if (!running) break;
                var notes = connection.unwrap(PGConnection.class).getNotifications(250);
                if ((notes != null && notes.length > 0) || ++idleTicks >= 40) { // safety poll every ~10s
                    idleTicks = 0;
                    processCommands(connection);
                }
            } catch (SQLException e) {
                connected = false;
                closeQuietly(connection);
                connection = null;
                if (!running) break;
                if (!warned) {
                    plugin.getLogger().warning("[Discord] Bridge database unavailable (" + e.getMessage() + "); retrying.");
                    warned = true;
                }
                sleep(backoffMs);
                backoffMs = Math.min(backoffMs * 2, 30_000);
            }
        }
        connected = false;
        closeQuietly(connection);
    }

    private Connection connect() throws SQLException {
        Properties props = new Properties();
        props.setProperty("user", config.getProperty("user"));
        props.setProperty("password", config.getProperty("password"));
        props.setProperty("ApplicationName", "matchbox-plugin");
        props.setProperty("tcpKeepAlive", "true");
        // Use the driver directly: DriverManager can't see drivers loaded by a plugin's own
        // library classloader ("No suitable driver found").
        Connection c = new org.postgresql.Driver().connect(config.getProperty("jdbc-url"), props);
        if (c == null) throw new SQLException("jdbc-url is not a PostgreSQL URL", "08001");
        c.setAutoCommit(true);
        try (Statement st = c.createStatement()) {
            st.execute("LISTEN mc_commands");
        }
        return c;
    }

    /** Runs queued writes in order. A lost connection keeps the task queued for the retry. */
    private void drainWrites(Connection c) throws SQLException {
        DbTask task;
        while ((task = writes.peek()) != null) {
            try {
                task.run(c);
            } catch (SQLException e) {
                if (isConnectionProblem(e)) throw e;
                plugin.getLogger().warning("[Discord] Bridge write failed: " + e.getMessage());
                task.failed(e);
            }
            writes.poll();
        }
    }

    private void processCommands(Connection c) throws SQLException {
        record Pending(long id, String command, double ageSeconds) {}
        List<Pending> pending = new ArrayList<>();
        try (Statement st = c.createStatement();
             ResultSet rs = st.executeQuery(
                 "select id, command, extract(epoch from now() - created_at) as age "
                     + "from frostbot.mc_commands where done_at is null order by id")) {
            while (rs.next()) pending.add(new Pending(rs.getLong("id"), rs.getString("command"), rs.getDouble("age")));
        }
        for (Pending p : pending) {
            boolean ok;
            String output;
            if (p.ageSeconds() > COMMAND_MAX_AGE_SECONDS) {
                ok = false;
                output = "Expired: the Minecraft server got this too late.";
            } else if (!ALLOWED_COMMAND.matcher(p.command()).matches()) {
                ok = false;
                output = "Not an allowed command: " + p.command();
            } else {
                plugin.getLogger().info("[Discord] Running '/" + p.command() + "' from Discord");
                Object[] result = runAsConsole(p.command());
                ok = (Boolean) result[0];
                output = (String) result[1];
            }
            try (PreparedStatement ps = c.prepareStatement(
                "update frostbot.mc_commands set done_at = now(), ok = ?, result = ? where id = ? and done_at is null")) {
                ps.setBoolean(1, ok);
                ps.setString(2, output);
                ps.setLong(3, p.id());
                ps.executeUpdate();
            }
        }
    }

    /** Runs a command on the main thread as a console-permission sender, capturing its output. */
    private Object[] runAsConsole(String command) {
        CompletableFuture<Object[]> future = new CompletableFuture<>();
        Bukkit.getScheduler().runTask(plugin, () -> {
            StringBuilder out = new StringBuilder();
            CommandSender sender = Bukkit.getServer().createCommandSender(component ->
                out.append(LegacyComponentSerializer.legacySection().serialize(component)).append('\n'));
            boolean dispatched;
            try {
                dispatched = Bukkit.dispatchCommand(sender, command);
            } catch (Exception e) {
                dispatched = false;
                out.append("§cError: ").append(e.getMessage()).append('\n');
            }
            // Command handlers report problems in red (§c) and still return true.
            boolean ok = dispatched && !out.toString().contains("§c");
            future.complete(new Object[] {ok, out.toString()});
        });
        try {
            return future.get(10, TimeUnit.SECONDS);
        } catch (Exception e) {
            return new Object[] {false, "The command didn't finish in time."};
        }
    }

    private static boolean isConnectionProblem(SQLException e) {
        String state = e.getSQLState();
        return state == null || state.startsWith("08") || state.startsWith("57P");
    }

    private static void closeQuietly(Connection c) {
        if (c == null) return;
        try {
            c.close();
        } catch (SQLException ignored) {
        }
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
