package net.frostonia.bridge;

import io.papermc.paper.event.player.AsyncChatEvent;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.Sound;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.entity.FoodLevelChangeEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.persistence.PersistentDataType;

import java.time.Duration;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Players must link their Discord account (/link) before they can play. Until then they're
 * locked: adventure mode, rooted to their spot, can't hurt or be hurt, use, break, pick up,
 * chat or run commands other than /link and /discord, with a title telling them what to do.
 * Linking in Discord frees them within a second (the bot's link NOTIFYs the bridge).
 * <p>
 * The lock is stored on the player (their real game mode, in their data), so it survives
 * restarts and is undone even if linking is turned off later. Until the link list has loaded
 * once (database down at startup), nobody new is locked: a database hiccup shouldn't lock the
 * whole server out. {@code frostonia.link.bypass} (not given to ops by default) skips the gate.
 */
final class LinkGate implements Listener {
    private static final Set<String> ALLOWED_COMMANDS = Set.of("link", "discord");
    private static final Title.Times TITLE_TIMES = Title.Times.times(Duration.ZERO, Duration.ofSeconds(3), Duration.ofMillis(500));

    private final Frostonia plugin;
    private final boolean enabled;
    private final NamespacedKey modeKey;
    private final Set<UUID> locked = ConcurrentHashMap.newKeySet(); // online + locked (chat is async)
    private Set<String> linked; // lower-case UUIDs; null until loaded. Main thread only.

    LinkGate(Frostonia plugin, boolean enabled) {
        this.plugin = plugin;
        this.enabled = enabled;
        this.modeKey = new NamespacedKey(plugin, "locked_mode");
        Bukkit.getScheduler().runTaskTimer(plugin, this::remind, 40L, 40L);
        for (Player p : Bukkit.getOnlinePlayers()) check(p, true); // /reload
    }

    /** From the bridge thread whenever the link list is (re)read. */
    void update(Set<String> uuids) {
        Bukkit.getScheduler().runTask(plugin, () -> {
            if (linked == null && enabled) plugin.getLogger().info("Link check is on: " + uuids.size() + " linked accounts.");
            linked = uuids;
            for (Player p : Bukkit.getOnlinePlayers()) check(p, false);
        });
    }

    boolean isLocked(Player p) {
        return locked.contains(p.getUniqueId());
    }

    private void check(Player p, boolean joined) {
        boolean marked = p.getPersistentDataContainer().has(modeKey, PersistentDataType.STRING);
        if (marked) locked.add(p.getUniqueId());
        if (!enabled) {
            if (marked) unlock(p, false);
            return;
        }
        if (linked == null) { // not loaded yet: keep existing locks, add none
            if (marked && joined) prompt(p);
            return;
        }
        boolean ok = linked.contains(p.getUniqueId().toString().toLowerCase()) || p.hasPermission("frostonia.link.bypass");
        if (ok) {
            if (marked) unlock(p, true);
        } else if (!marked) {
            lock(p);
        } else if (joined) {
            p.setGameMode(GameMode.ADVENTURE); // something may have changed it while they were away
            prompt(p);
        }
    }

    private void lock(Player p) {
        p.getPersistentDataContainer().set(modeKey, PersistentDataType.STRING, p.getGameMode().name());
        locked.add(p.getUniqueId());
        p.setGameMode(GameMode.ADVENTURE);
        p.closeInventory();
        prompt(p);
    }

    private void unlock(Player p, boolean announce) {
        String mode = p.getPersistentDataContainer().get(modeKey, PersistentDataType.STRING);
        p.getPersistentDataContainer().remove(modeKey);
        locked.remove(p.getUniqueId());
        GameMode restore = GameMode.SURVIVAL;
        try {
            if (mode != null) restore = GameMode.valueOf(mode);
        } catch (IllegalArgumentException ignored) {
        }
        p.setGameMode(restore);
        if (!announce) return;
        p.showTitle(Title.title(Component.text("Linked!", NamedTextColor.GREEN),
            Component.text("Have fun on Frostonia", NamedTextColor.GRAY),
            Title.Times.times(Duration.ofMillis(200), Duration.ofSeconds(3), Duration.ofSeconds(1))));
        p.playSound(p.getLocation(), Sound.ENTITY_PLAYER_LEVELUP, 1f, 1f);
    }

    /** The on-screen instructions plus a fresh link code in chat. */
    private void prompt(Player p) {
        showTitle(p);
        plugin.giveLinkCode(p);
    }

    private static void showTitle(Player p) {
        p.showTitle(Title.title(Component.text("Link your Discord", NamedTextColor.AQUA),
            Component.text("Send the code from chat in the Discord server to play", NamedTextColor.GRAY), TITLE_TIMES));
    }

    /** Keeps the title up (re-sent before it fades) and the hint in the action bar. */
    private void remind() {
        for (Player p : Bukkit.getOnlinePlayers()) {
            if (!isLocked(p)) continue;
            showTitle(p);
            p.sendActionBar(Component.text("Lost the code? Type /link", NamedTextColor.YELLOW));
        }
    }

    private void blocked(Player p) {
        p.sendActionBar(Component.text("Link your Discord first: type /link", NamedTextColor.RED));
    }

    // ---------------------------------------------------------------- join / quit

    @EventHandler(priority = EventPriority.LOW)
    public void onJoin(PlayerJoinEvent event) {
        check(event.getPlayer(), true);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent event) {
        locked.remove(event.getPlayer().getUniqueId()); // the mark stays in their data
    }

    // ---------------------------------------------------------------- what a locked player can't do

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onMove(PlayerMoveEvent event) {
        if (!isLocked(event.getPlayer())) return;
        Location from = event.getFrom();
        Location to = event.getTo();
        if (from.getBlockX() == to.getBlockX() && from.getBlockZ() == to.getBlockZ()) return; // looking around / falling is fine
        Location back = from.clone();
        back.setY(to.getY());
        back.setYaw(to.getYaw());
        back.setPitch(to.getPitch());
        event.setTo(back);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onInteract(PlayerInteractEvent event) {
        if (isLocked(event.getPlayer())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onInteractEntity(PlayerInteractEntityEvent event) {
        if (isLocked(event.getPlayer())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onAttack(EntityDamageByEntityEvent event) {
        Entity damager = event.getDamager();
        if (damager instanceof Projectile proj && proj.getShooter() instanceof Entity shooter) damager = shooter;
        if (damager instanceof Player p && isLocked(p)) {
            event.setCancelled(true);
            blocked(p);
        }
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onHurt(EntityDamageEvent event) {
        if (event.getEntity() instanceof Player p && isLocked(p)) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onTargeted(EntityTargetLivingEntityEvent event) {
        if (event.getTarget() instanceof Player p && isLocked(p)) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onHunger(FoodLevelChangeEvent event) {
        if (event.getEntity() instanceof Player p && isLocked(p)) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onPickup(EntityPickupItemEvent event) {
        if (event.getEntity() instanceof Player p && isLocked(p)) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onDrop(PlayerDropItemEvent event) {
        cancelFor(event.getPlayer(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onOpen(InventoryOpenEvent event) {
        if (event.getPlayer() instanceof Player p) cancelFor(p, event);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent event) {
        cancelFor(event.getPlayer(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent event) {
        cancelFor(event.getPlayer(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onChat(AsyncChatEvent event) {
        cancelFor(event.getPlayer(), event);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onCommand(PlayerCommandPreprocessEvent event) {
        if (!isLocked(event.getPlayer())) return;
        String label = event.getMessage().substring(1).split(" ", 2)[0].toLowerCase();
        label = label.substring(label.indexOf(':') + 1); // frostonia:link
        if (!ALLOWED_COMMANDS.contains(label)) cancelFor(event.getPlayer(), event);
    }

    private void cancelFor(Player p, Cancellable event) {
        if (!isLocked(p)) return;
        event.setCancelled(true);
        blocked(p);
    }
}
