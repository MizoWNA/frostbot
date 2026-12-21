package net.frostonia.bridge;

import io.papermc.paper.advancement.AdvancementDisplay;
import io.papermc.paper.event.player.AsyncChatEvent;
import io.papermc.paper.text.PaperComponents;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.serializer.legacy.LegacyComponentSerializer;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.GameRules;
import org.bukkit.command.Command;
import org.bukkit.OfflinePlayer;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.metadata.MetadataValue;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.profile.PlayerTextures;

import java.net.URL;
import java.security.SecureRandom;
import java.sql.PreparedStatement;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/**
 * Frostonia: the server half of FrostBot's #dcmc chat bridge (replaces DiscordSRV).
 * Chat, joins/leaves, deaths and advancements go to Discord; Discord messages show in game;
 * {@code /link} links your account (the same link Matchbox uses), {@code /discord} the invite.
 * Unlinked players are locked until they link (see {@link LinkGate}). {@code /sethome} and
 * {@code /home} with a cooldown live in {@link Homes}, invisible killers stay anonymous ({@link InvisKill}), {@code /setspawn} and {@code /spawn} in {@link Spawn}; {@code frst mc news} boss bars in {@link News}.
 * Players in a Matchbox game are left out both ways (no chat leaks from or into a game).
 */
public final class Frostonia extends JavaPlugin implements Listener {
    private static final String CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    private static final int CODE_MINUTES = 10;
    // Vanilla translations (death messages, advancement titles) flattened to plain English.
    private static final PlainTextComponentSerializer PLAIN =
        PlainTextComponentSerializer.builder().flattener(PaperComponents.flattener()).build();

    private final SecureRandom random = new SecureRandom();
    private Bridge bridge;
    private Grief grief;
    WorldMap worldMap;
    private LinkGate gate;
    private News news;
    private boolean chatBridge;
    private boolean matchbox;

    @Override
    public void onEnable() {
        // chat-bridge=false (e.g. a test server on the same database): only /link and the link
        // check run; no chat, notices, player list or Discord messages, so the real server's
        // #dcmc isn't touched.
        bridge = Bridge.load(this, this::showInbox, uuids -> gate.update(uuids), this::runConsole, list -> news.update(list), this::applyBans);
        chatBridge = bridge != null && bridge.chatBridge();
        // Always registered: with the bridge off it only releases players locked earlier.
        boolean requireLink = bridge != null && !"false".equalsIgnoreCase(bridge.property("require-link", "true").trim());
        gate = new LinkGate(this, requireLink);
        getServer().getPluginManager().registerEvents(gate, this);
        getServer().getPluginManager().registerEvents(new InvisKill(this), this);
        matchbox = getServer().getPluginManager().isPluginEnabled("Matchbox");
        Homes homes = new Homes(this);
        for (String name : List.of("sethome", "home", "homecooldown")) getCommand(name).setExecutor(homes);
        Spawn spawn = new Spawn(this);
        for (String name : List.of("setspawn", "spawn", "spawncooldown")) getCommand(name).setExecutor(spawn);
        SpawnProtection protection = new SpawnProtection(this, spawn);
        getServer().getPluginManager().registerEvents(protection, this);
        getCommand("spawnprotect").setExecutor(protection);
        news = new News(this);
        getServer().getPluginManager().registerEvents(news, this);
        getCommand("news").setExecutor(news);
        if (bridge == null) return;
        bridge.start();
        if (!chatBridge) {
            getLogger().info("chat-bridge=false: only linking is on.");
            return;
        }
        bridge.event("start", null, null, null, null);
        bridge.submit(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                "insert into frostbot.mc_server (id, online, max_players, started_at, updated_at) values (1, '{}', ?, now(), now()) "
                    + "on conflict (id) do update set online = '{}', max_players = excluded.max_players, started_at = now(), updated_at = now()")) {
                ps.setInt(1, Bukkit.getMaxPlayers());
                ps.executeUpdate();
            }
        });
        getServer().getPluginManager().registerEvents(this, this);
        getServer().getPluginManager().registerEvents(new Stats(this, bridge), this);
        grief = new Grief(this, bridge);
        worldMap = new WorldMap(this, bridge);
        getServer().getPluginManager().registerEvents(worldMap, this);
        getCommand("frostmap").setExecutor(worldMap);
        EndGate endGate = new EndGate(this);
        getServer().getPluginManager().registerEvents(endGate, this);
        getCommand("theend").setExecutor(endGate);
        getCommand("theend").setTabCompleter(endGate);
        getServer().getPluginManager().registerEvents(grief, this);
        Bukkit.getScheduler().runTaskTimer(this, this::publishOnline, 20L, 15 * 20L);
    }

    @Override
    public void onDisable() {
        if (bridge == null) return;
        if (grief != null) grief.flush();
        if (!chatBridge) {
            bridge.stop();
            return;
        }
        bridge.event("stop", null, null, null, null);
        // Mark the server down right away instead of letting the row go stale.
        bridge.submit(c -> {
            try (var st = c.createStatement()) {
                st.executeUpdate("update frostbot.mc_server set online = '{}', updated_at = now() - interval '1 hour' where id = 1");
            }
        });
        bridge.stop();
    }

    // ---------------------------------------------------------------- game → Discord

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChat(AsyncChatEvent event) {
        Player p = event.getPlayer();
        if (hidden(p)) return;
        String text = PLAIN.serialize(event.message()).trim();
        if (!text.isEmpty()) send("chat", p, text);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent event) {
        Player p = event.getPlayer();
        // Keep linked names current (renames, and links imported from DiscordSRV without a name).
        String uuid = p.getUniqueId().toString();
        String name = p.getName();
        bridge.submit(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                "update frostbot.mc_links set mc_name = ? where mc_uuid = ? and mc_name is distinct from ?")) {
                ps.setString(1, name);
                ps.setString(2, uuid);
                ps.setString(3, name);
                ps.executeUpdate();
            }
        });
        if (event.joinMessage() == null || vanished(p)) return;
        send(p.hasPlayedBefore() ? "join" : "first_join", p, null);
        publishOnline();
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent event) {
        Player p = event.getPlayer();
        if (event.quitMessage() == null || vanished(p)) return;
        send("leave", p, null);
        Bukkit.getScheduler().runTask(this, this::publishOnline); // after they're gone from the list
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDeath(PlayerDeathEvent event) {
        Player p = event.getPlayer();
        if (event.deathMessage() == null || hidden(p)) return;
        String text = PLAIN.serialize(event.deathMessage()).trim();
        if (!text.isEmpty()) send("death", p, text);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onAdvancement(PlayerAdvancementDoneEvent event) {
        Player p = event.getPlayer();
        AdvancementDisplay display = event.getAdvancement().getDisplay();
        // Only what vanilla would announce in chat: recipes and hidden/silent ones have no display or don't announce.
        if (display == null || !display.doesAnnounceToChat() || event.message() == null || hidden(p)) return;
        if (Boolean.FALSE.equals(p.getWorld().getGameRuleValue(GameRules.SHOW_ADVANCEMENT_MESSAGES))) return;
        send("advancement", p, PLAIN.serialize(display.title()).trim());
    }

    private void send(String kind, Player p, String text) {
        bridge.event(kind, p.getUniqueId().toString(), p.getName(), skinId(p), text);
    }

    private void publishOnline() {
        List<String> names = new ArrayList<>();
        for (Player p : Bukkit.getOnlinePlayers()) if (!vanished(p)) names.add(p.getName());
        names.sort(String.CASE_INSENSITIVE_ORDER);
        int max = Bukkit.getMaxPlayers();
        bridge.submit(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                "insert into frostbot.mc_server (id, online, max_players, updated_at) values (1, ?, ?, now()) "
                    + "on conflict (id) do update set online = excluded.online, max_players = excluded.max_players, updated_at = now()")) {
                ps.setArray(1, c.createArrayOf("text", names.toArray()));
                ps.setInt(2, max);
                ps.executeUpdate();
            }
        });
    }

    /**
     * The skin's texture id when it's a Mojang-hosted skin (also what SkinsRestorer sets), so the
     * Discord face matches what people see in game. Null = let the bot look it up by name.
     */
    static String skinId(Player p) {
        try {
            PlayerTextures textures = p.getPlayerProfile().getTextures();
            URL skin = textures.getSkin();
            if (skin == null || !"textures.minecraft.net".equals(skin.getHost())) return null;
            String path = skin.getPath();
            return path.substring(path.lastIndexOf('/') + 1);
        } catch (RuntimeException e) {
            return null;
        }
    }

    // ---------------------------------------------------------------- Discord → game

    /** Called on the bridge thread with new #dcmc messages; shows them on the main thread. */
    private void showInbox(List<Bridge.Inbox> messages) {
        Bukkit.getScheduler().runTask(this, () -> {
            for (Bridge.Inbox m : messages) {
                Component line = format(m);
                getServer().getConsoleSender().sendMessage(line);
                for (Player p : Bukkit.getOnlinePlayers()) {
                    if (!inMatchboxGame(p)) p.sendMessage(line);
                }
            }
        });
    }

    /** [Discord | Role] Name (replying to X) » message, like DiscordSRV's default. */
    private static Component format(Bridge.Inbox m) {
        Component tag = Component.text("[", NamedTextColor.GRAY).append(Component.text("Discord", NamedTextColor.AQUA));
        if (m.roleName() != null) {
            TextColor color = m.roleColor() == null ? null : TextColor.fromHexString(m.roleColor());
            tag = tag.append(Component.text(" | ", NamedTextColor.GRAY)).append(Component.text(m.roleName(), color == null ? NamedTextColor.WHITE : color));
        }
        tag = tag.append(Component.text("] ", NamedTextColor.GRAY));
        Component line = tag.append(Component.text(m.author(), NamedTextColor.WHITE));
        if (m.replyTo() != null) line = line.append(Component.text(" (replying to " + m.replyTo() + ")", NamedTextColor.GRAY));
        return line.append(Component.text(" » ", NamedTextColor.DARK_GRAY)).append(Component.text(m.text(), NamedTextColor.WHITE));
    }

    // ---------------------------------------------------------------- Discord bans

    /** Mirrors Discord bans/unbans (bridge thread → main thread), then marks them done. */
    private void applyBans(List<Bridge.BanRequest> requests) {
        Bukkit.getScheduler().runTask(this, () -> {
            var bans = Bukkit.getBanList(org.bukkit.BanList.Type.PROFILE);
            for (Bridge.BanRequest b : requests) {
                UUID uuid;
                try {
                    uuid = UUID.fromString(b.mcUuid());
                } catch (IllegalArgumentException e) {
                    bridge.banDone(b.id());
                    continue;
                }
                var profile = Bukkit.createProfile(uuid, b.mcName());
                if ("ban".equals(b.action())) {
                    String reason = "Banned from the Frostonia Discord" + (b.reason() == null || b.reason().isBlank() ? "" : ": " + b.reason());
                    ((org.bukkit.ban.ProfileBanList) bans).addBan(profile, reason, (java.util.Date) null, "FrostBot");
                    Player online = Bukkit.getPlayer(uuid);
                    if (online != null) online.kick(Component.text(reason, NamedTextColor.RED));
                    getLogger().info("Banned " + b.mcName() + " (banned on Discord)");
                } else {
                    ((org.bukkit.ban.ProfileBanList) bans).pardon(profile);
                    getLogger().info("Unbanned " + b.mcName() + " (unbanned on Discord)");
                }
                bridge.banDone(b.id());
            }
        });
    }

    // ---------------------------------------------------------------- frst mc run

    /**
     * {@code frst mc run <command>} from Discord: only for members whose linked account is op
     * here (the server's own ops list, so deopping someone in game takes it away at once).
     * Runs with console permissions; output comes back to Discord. Bridge thread, blocks ≤ 10 s.
     */
    private Bridge.ConsoleResult runConsole(Bridge.ConsoleRequest req) {
        if (req.mcUuid() == null) {
            return new Bridge.ConsoleResult(false, "Your Discord account isn't linked. Type /link in Minecraft first.");
        }
        String command = req.command().strip();
        if (command.startsWith("/")) command = command.substring(1);
        if (command.isBlank()) return new Bridge.ConsoleResult(false, "No command given.");
        String run = command;
        // Reloading ourselves mid-command would leave this thread waiting on its own reload (a
        // 5 second server stall), so answer first and reload a moment later.
        boolean selfReload = run.equalsIgnoreCase("plugman reload " + getName());
        CompletableFuture<Bridge.ConsoleResult> future = new CompletableFuture<>();
        Bukkit.getScheduler().runTask(this, () -> {
            OfflinePlayer who;
            try {
                who = Bukkit.getOfflinePlayer(UUID.fromString(req.mcUuid()));
            } catch (IllegalArgumentException e) {
                future.complete(new Bridge.ConsoleResult(false, "Your link looks broken. Relink with /link."));
                return;
            }
            if (!who.isOp()) {
                getLogger().warning("Refused '/" + run + "' from Discord: " + req.mcName() + " is not op.");
                future.complete(new Bridge.ConsoleResult(false, "Only ops can run server commands. Your linked account ("
                    + req.mcName() + ") isn't op on the server."));
                return;
            }
            getLogger().info(req.mcName() + " ran '/" + run + "' from Discord");
            if (selfReload) {
                Bukkit.getScheduler().runTaskLater(this,
                    () -> Bukkit.dispatchCommand(Bukkit.getConsoleSender(), run), 40L);
                future.complete(new Bridge.ConsoleResult(true, "Reloading " + getName() + " in 2 seconds."));
                return;
            }
            StringBuilder out = new StringBuilder();
            CommandSender sender = Bukkit.getServer().createCommandSender(component ->
                out.append(LegacyComponentSerializer.legacySection().serialize(component)).append('\n'));
            boolean dispatched;
            try {
                dispatched = Bukkit.dispatchCommand(sender, run);
            } catch (RuntimeException e) {
                dispatched = false;
                out.append("§cError: ").append(e.getMessage()).append('\n');
            }
            // Handlers report problems in red (§c) and often still return true.
            boolean ok = dispatched && !out.toString().contains("§c");
            if (!dispatched && out.isEmpty()) out.append("Unknown command: ").append(run.split(" ", 2)[0]);
            future.complete(new Bridge.ConsoleResult(ok, out.toString()));
        });
        try {
            return future.get(10, TimeUnit.SECONDS);
        } catch (Exception e) {
            return new Bridge.ConsoleResult(false, "The command didn't finish within 10 seconds (it may still have run).");
        }
    }

    // ---------------------------------------------------------------- commands

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (command.getName().equalsIgnoreCase("discord")) {
            String invite = bridge == null ? "https://discord.gg/frostonia" : bridge.property("discord-invite", "https://discord.gg/frostonia");
            sender.sendMessage(Component.text("Join us on Discord: ", NamedTextColor.AQUA)
                .append(Component.text(invite, NamedTextColor.WHITE).clickEvent(ClickEvent.openUrl(invite))));
            return true;
        }
        if (!(sender instanceof Player player)) {
            sender.sendMessage("Only players can link.");
            return true;
        }
        if (bridge == null) {
            player.sendMessage(Component.text("Linking is off on this server right now.", NamedTextColor.RED));
            return true;
        }
        giveLinkCode(player);
        return true;
    }

    /** Makes a fresh link code (replacing any older one) and shows it in chat. */
    void giveLinkCode(Player player) {
        if (bridge == null) return;
        StringBuilder code = new StringBuilder(6);
        for (int i = 0; i < 6; i++) code.append(CODE_ALPHABET.charAt(random.nextInt(CODE_ALPHABET.length())));
        String uuid = player.getUniqueId().toString();
        String name = player.getName();
        String prefix = bridge.property("discord-prefix", "frst");
        bridge.submit(c -> {
            try (PreparedStatement del = c.prepareStatement("delete from frostbot.mc_link_codes where mc_uuid = ? or expires_at < now()")) {
                del.setString(1, uuid);
                del.executeUpdate();
            }
            try (PreparedStatement ins = c.prepareStatement(
                "insert into frostbot.mc_link_codes (code, mc_uuid, mc_name, expires_at) values (?, ?, ?, now() + make_interval(mins => ?))")) {
                ins.setString(1, code.toString());
                ins.setString(2, uuid);
                ins.setString(3, name);
                ins.setInt(4, CODE_MINUTES);
                ins.executeUpdate();
            }
            String cmd = prefix + " mc link " + code;
            Bukkit.getScheduler().runTask(this, () -> player.sendMessage(
                Component.text("Your link code: ", NamedTextColor.AQUA)
                    .append(Component.text(code.toString(), NamedTextColor.WHITE)
                        .clickEvent(ClickEvent.copyToClipboard(cmd))
                        .hoverEvent(HoverEvent.showText(Component.text("Click to copy"))))
                    .append(Component.text("\nIn the Discord server, type ", NamedTextColor.GRAY))
                    .append(Component.text(cmd, NamedTextColor.WHITE).clickEvent(ClickEvent.copyToClipboard(cmd)))
                    .append(Component.text(" (works for " + CODE_MINUTES + " minutes).", NamedTextColor.GRAY))));
        });
    }

    // ---------------------------------------------------------------- who to leave out

    /** Vanished (any vanish plugin that sets the usual "vanished" metadata) or in a Matchbox game. */
    private boolean hidden(Player p) {
        return vanished(p) || inMatchboxGame(p);
    }

    private static boolean vanished(Player p) {
        for (MetadataValue v : p.getMetadata("vanished")) if (v.asBoolean()) return true;
        return false;
    }

    boolean inMatchboxGame(Player p) {
        if (!matchbox) return false;
        try {
            return com.ohacd.matchbox.api.MatchboxAPI.getPlayerSession(p).isPresent();
        } catch (LinkageError | RuntimeException e) {
            matchbox = false; // an incompatible Matchbox version: stop asking
            return false;
        }
    }
}
