package net.frostonia.bridge;

import org.bukkit.plugin.Plugin;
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
import java.util.HashSet;
import java.util.List;
import java.util.Properties;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.function.Consumer;

/**
 * FrostBot's Postgres, as seen from the server. One background thread does every database call
 * in order; nothing here touches the Bukkit API (callers hop to the main thread themselves).
 * <ul>
 *   <li>game → Discord: rows in {@code frostbot.mc_events}; the bot posts them in #dcmc.</li>
 *   <li>Discord → game: the bot inserts into {@code frostbot.mc_inbox} and NOTIFYs; this LISTENs,
 *       claims the rows and hands them to {@code onInbox}.</li>
 *   <li>{@code frostbot.mc_server}: who's online, refreshed every 15 s (stale = server down).</li>
 *   <li>{@code frostbot.mc_links}: the linked UUIDs, re-read whenever a link changes (NOTIFY
 *       {@code mc_links}) and handed to {@code onLinks}, so a new link frees the player at once.</li>
 *   <li>{@code frostbot.mc_news}: current announcements, re-read on NOTIFY {@code mc_news}.</li>
 *   <li>{@code frostbot.mc_bans}: Discord bans/unbans to apply here, on NOTIFY {@code mc_bans}.</li>
 * </ul>
 * Lost connections retry with backoff and keep queued writes, so a database hiccup only delays
 * messages. Login: the same restricted {@code matchbox_plugin} role as Matchbox
 * ({@code bridge.properties}, written by FrostBot's {@code scripts/mc-role.js}).
 */
final class Bridge {
    /** A unit of database work for the bridge thread. */
    interface Task {
        void run(Connection c) throws SQLException;
    }

    record Inbox(String author, String roleName, String roleColor, String replyTo, String text) {}

    /** {@code frst mc run}: who asked (their link, null if unlinked) and what to run. */
    record ConsoleRequest(String command, String discordId, String mcUuid, String mcName) {}

    record ConsoleResult(boolean ok, String output) {}

    /** {@code frst mc news}: an announcement for the boss bar. Times in epoch ms (expires 0 = never). */
    record News(long id, String text, long createdAt, long expiresAt) {}

    /** A Discord ban/unban to mirror in Minecraft ({@code frostbot.mc_bans}). */
    record BanRequest(long id, String action, String mcUuid, String mcName, String reason) {}

    /** Checks and runs a console request; called on the bridge thread, may block (≤ ~10 s). */
    interface Console {
        ConsoleResult run(ConsoleRequest request);
    }

    /** Console requests older than this (server was down or busy) are refused, not run late. */
    private static final int CONSOLE_MAX_AGE_SECONDS = 15;

    /** Discord messages that waited longer than this (server was down) are dropped, not shown late. */
    private static final int INBOX_MAX_AGE_SECONDS = 60;

    private final Plugin plugin;
    private final Properties config;
    private final Consumer<List<Inbox>> onInbox;
    private final Consumer<Set<String>> onLinks;
    private final Console console;
    private final Consumer<List<News>> onNews;
    private final Consumer<List<BanRequest>> onBans;
    private final BlockingQueue<Task> writes = new LinkedBlockingQueue<>();
    private volatile boolean running;
    private Thread worker;

    private Bridge(Plugin plugin, Properties config, Consumer<List<Inbox>> onInbox, Consumer<Set<String>> onLinks, Console console,
                   Consumer<List<News>> onNews, Consumer<List<BanRequest>> onBans) {
        this.plugin = plugin;
        this.config = config;
        // chat-bridge=false: links only, never claim Discord messages meant for the real server.
        this.onInbox = chatBridge(config) ? onInbox : null;
        this.onLinks = onLinks;
        this.console = chatBridge(config) ? console : null; // a test server never runs real commands
        this.onNews = onNews;
        this.onBans = chatBridge(config) ? onBans : null; // a test server doesn't apply real bans
    }

    /**
     * Reads {@code plugins/Frostonia/bridge.properties}, or Matchbox's copy when there is none,
     * so a server that already has Matchbox set up needs nothing new. Null = bridge off.
     */
    static Bridge load(Plugin plugin, Consumer<List<Inbox>> onInbox, Consumer<Set<String>> onLinks, Console console,
                       Consumer<List<News>> onNews, Consumer<List<BanRequest>> onBans) {
        File own = new File(plugin.getDataFolder(), "bridge.properties");
        File matchbox = new File(plugin.getDataFolder().getParentFile(), "Matchbox/bridge.properties");
        File file = own.isFile() ? own : matchbox;
        if (!file.isFile()) {
            plugin.getLogger().warning("No bridge.properties (in plugins/Frostonia or plugins/Matchbox); the Discord bridge is off.");
            return null;
        }
        Properties props = new Properties();
        try (FileReader reader = new FileReader(file)) {
            props.load(reader);
        } catch (IOException e) {
            plugin.getLogger().warning("Couldn't read " + file + ": " + e.getMessage());
            return null;
        }
        for (String key : List.of("jdbc-url", "user", "password")) {
            if (props.getProperty(key, "").isBlank()) {
                plugin.getLogger().warning(file + " is missing '" + key + "'; the Discord bridge is off.");
                return null;
            }
        }
        plugin.getLogger().info("Using database login from " + file.getPath());
        return new Bridge(plugin, props, onInbox, onLinks, console, onNews, onBans);
    }

    static boolean chatBridge(Properties config) {
        return !"false".equalsIgnoreCase(config.getProperty("chat-bridge", "true").trim());
    }

    boolean chatBridge() {
        return onInbox != null;
    }

    String property(String key, String fallback) {
        return config.getProperty(key, fallback);
    }

    void start() {
        running = true;
        worker = new Thread(this::loop, "Frostonia-Bridge");
        worker.setDaemon(true);
        worker.start();
    }

    /** Stops after flushing what's queued (waits up to 5 s, e.g. for the "server stopped" event). */
    void stop() {
        running = false;
        if (worker == null) return;
        try {
            worker.join(5000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    void submit(Task task) {
        writes.add(task);
    }

    /** Queues a game → Discord event. {@code skin} = texture id for the face picture, or null. */
    void event(String kind, String uuid, String name, String skin, String text) {
        submit(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                "insert into frostbot.mc_events (kind, mc_uuid, mc_name, skin, text) values (?, ?, ?, ?, ?)")) {
                ps.setString(1, kind);
                ps.setString(2, uuid);
                ps.setString(3, name);
                ps.setString(4, skin);
                ps.setString(5, text == null ? "" : text);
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
        int linkTicks = 0;
        while (running || (!writes.isEmpty() && connection != null)) {
            try {
                if (connection == null) {
                    connection = connect();
                    plugin.getLogger().info(warned ? "Reconnected to the FrostBot database." : onInbox != null ? "Connected to FrostBot; the Discord chat bridge is on." : "Connected to FrostBot (linking only).");
                    warned = false;
                    backoffMs = 1000;
                    if (onInbox != null) readInbox(connection);
                    if (console != null) readConsole(connection);
                    readLinks(connection);
                    readNews(connection);
                    if (onBans != null) readBans(connection);
                }
                drainWrites(connection);
                if (!running) break;
                var notes = connection.unwrap(PGConnection.class).getNotifications(250);
                boolean inbox = ++idleTicks >= 40; // safety polls: inbox every ~10 s, links every ~60 s
                boolean links = ++linkTicks >= 240;
                boolean consoleDue = inbox;
                boolean news = links;
                boolean bans = links;
                if (notes != null) {
                    for (var n : notes) {
                        if ("mc_links".equals(n.getName())) links = true;
                        else if ("mc_news".equals(n.getName())) news = true;
                        else if ("mc_bans".equals(n.getName())) bans = true;
                        else if ("mc_console".equals(n.getName())) consoleDue = true;
                        else inbox = true;
                    }
                }
                if (inbox) {
                    idleTicks = 0;
                    if (onInbox != null) readInbox(connection);
                }
                if (consoleDue && console != null) readConsole(connection);
                if (links) {
                    linkTicks = 0;
                    readLinks(connection);
                }
                if (news) readNews(connection);
                if (bans && onBans != null) readBans(connection);
            } catch (SQLException e) {
                closeQuietly(connection);
                connection = null;
                if (!running) break;
                if (!warned) {
                    plugin.getLogger().warning("FrostBot database unavailable (" + e.getMessage() + "); retrying.");
                    warned = true;
                }
                sleep(backoffMs);
                backoffMs = Math.min(backoffMs * 2, 30_000);
            }
        }
        closeQuietly(connection);
    }

    private Connection connect() throws SQLException {
        Properties props = new Properties();
        props.setProperty("user", config.getProperty("user"));
        props.setProperty("password", config.getProperty("password"));
        props.setProperty("ApplicationName", "frostonia-plugin");
        props.setProperty("tcpKeepAlive", "true");
        // The driver directly: DriverManager can't see drivers from a plugin's library classloader.
        Connection c = new org.postgresql.Driver().connect(config.getProperty("jdbc-url"), props);
        if (c == null) throw new SQLException("jdbc-url is not a PostgreSQL URL", "08001");
        c.setAutoCommit(true);
        try (Statement st = c.createStatement()) {
            if (onInbox != null) st.execute("LISTEN mc_inbox"); // null = links only (chat-bridge=false)
            if (console != null) st.execute("LISTEN mc_console");
            st.execute("LISTEN mc_links");
            st.execute("LISTEN mc_news");
            if (onBans != null) st.execute("LISTEN mc_bans");
        }
        return c;
    }

    /** Runs queued writes in order. A lost connection keeps the task queued for the retry. */
    private void drainWrites(Connection c) throws SQLException {
        Task task;
        while ((task = writes.peek()) != null) {
            try {
                task.run(c);
            } catch (SQLException e) {
                if (isConnectionProblem(e)) throw e;
                plugin.getLogger().warning("Bridge write failed: " + e.getMessage());
            }
            writes.poll();
        }
    }

    private void readInbox(Connection c) throws SQLException {
        List<Inbox> fresh = new ArrayList<>();
        try (Statement st = c.createStatement();
             ResultSet rs = st.executeQuery(
                 "update frostbot.mc_inbox set delivered_at = now() where delivered_at is null "
                     + "returning id, author, role_name, role_color, reply_to, text, "
                     + "extract(epoch from now() - created_at) as age")) {
            List<Object[]> rows = new ArrayList<>();
            while (rs.next()) {
                if (rs.getDouble("age") > INBOX_MAX_AGE_SECONDS) continue;
                rows.add(new Object[] {rs.getLong("id"), new Inbox(rs.getString("author"), rs.getString("role_name"),
                    rs.getString("role_color"), rs.getString("reply_to"), rs.getString("text"))});
            }
            rows.sort((a, b) -> Long.compare((Long) a[0], (Long) b[0]));
            for (Object[] r : rows) fresh.add((Inbox) r[1]);
        }
        if (!fresh.isEmpty()) onInbox.accept(fresh);
    }

    /** Runs waiting {@code frst mc run} requests in order and writes each result back. */
    private void readConsole(Connection c) throws SQLException {
        record Pending(long id, ConsoleRequest request, double age) {}
        List<Pending> pending = new ArrayList<>();
        try (Statement st = c.createStatement();
             ResultSet rs = st.executeQuery(
                 "select k.id, k.command, k.discord_id, l.mc_uuid, l.mc_name, extract(epoch from now() - k.created_at) as age "
                     + "from frostbot.mc_console k left join frostbot.mc_links l on l.discord_id = k.discord_id "
                     + "where k.done_at is null order by k.id")) {
            while (rs.next()) {
                pending.add(new Pending(rs.getLong("id"), new ConsoleRequest(rs.getString("command"), rs.getString("discord_id"),
                    rs.getString("mc_uuid"), rs.getString("mc_name")), rs.getDouble("age")));
            }
        }
        for (Pending p : pending) {
            ConsoleResult result = p.age() > CONSOLE_MAX_AGE_SECONDS
                ? new ConsoleResult(false, "Expired: the Minecraft server got this too late, so it wasn't run.")
                : console.run(p.request());
            try (PreparedStatement ps = c.prepareStatement(
                "update frostbot.mc_console set done_at = now(), ok = ?, result = ?, mc_name = ? where id = ? and done_at is null")) {
                ps.setBoolean(1, result.ok());
                ps.setString(2, result.output());
                ps.setString(3, p.request().mcName());
                ps.setLong(4, p.id());
                ps.executeUpdate();
            }
        }
    }

    private void readLinks(Connection c) throws SQLException {
        Set<String> uuids = new HashSet<>();
        try (Statement st = c.createStatement(); ResultSet rs = st.executeQuery("select mc_uuid from frostbot.mc_links")) {
            while (rs.next()) uuids.add(rs.getString(1).toLowerCase());
        }
        onLinks.accept(uuids);
    }

    private void readNews(Connection c) throws SQLException {
        List<News> news = new ArrayList<>();
        try (Statement st = c.createStatement(); ResultSet rs = st.executeQuery(
            "select id, text, extract(epoch from created_at) * 1000 as created, "
                + "coalesce(extract(epoch from expires_at) * 1000, 0) as expires from frostbot.mc_news "
                + "where cleared_at is null and (expires_at is null or expires_at > now()) order by id")) {
            while (rs.next()) news.add(new News(rs.getLong("id"), rs.getString("text"), rs.getLong("created"), rs.getLong("expires")));
        }
        onNews.accept(news);
    }

    /** Pending bans; the plugin applies them and marks them done with {@link #banDone}. */
    private void readBans(Connection c) throws SQLException {
        List<BanRequest> pending = new ArrayList<>();
        try (Statement st = c.createStatement(); ResultSet rs = st.executeQuery(
            "select id, action, mc_uuid, mc_name, reason from frostbot.mc_bans where done_at is null order by id")) {
            while (rs.next()) pending.add(new BanRequest(rs.getLong("id"), rs.getString("action"), rs.getString("mc_uuid"),
                rs.getString("mc_name"), rs.getString("reason")));
        }
        if (!pending.isEmpty()) onBans.accept(pending);
    }

    void banDone(long id) {
        submit(c -> {
            try (PreparedStatement ps = c.prepareStatement("update frostbot.mc_bans set done_at = now() where id = ? and done_at is null")) {
                ps.setLong(1, id);
                ps.executeUpdate();
            }
        });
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
