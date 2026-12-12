package net.frostonia.bridge;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Location;
import org.bukkit.block.Block;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabExecutor;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.BlockSpreadEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.hanging.HangingBreakByEntityEvent;
import org.bukkit.event.hanging.HangingBreakEvent;
import org.bukkit.event.hanging.HangingPlaceEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.block.Action;

import java.util.List;
import java.util.Locale;

/**
 * Spawn protection: within {@code spawn-protection-radius} blocks of the /setspawn spot (measured
 * flat, any height) blocks can't be broken, placed, burned or blown up, and nothing pushes or
 * flows in from outside. Players with {@code frostonia.spawn.build} (ops) can still build.
 * Chests, doors, buttons etc. still work. Players inside can't be hurt (except by the void or
 * /kill) and can't attack players outside. {@code /spawnprotect <radius|off|damage on|off>}.
 */
final class SpawnProtection implements Listener, TabExecutor {
    private static final int DEFAULT_RADIUS = 200;

    private final Frostonia plugin;
    private final Spawn spawn;

    SpawnProtection(Frostonia plugin, Spawn spawn) {
        this.plugin = plugin;
        this.spawn = spawn;
        plugin.getConfig().addDefault("spawn-protection-radius", DEFAULT_RADIUS);
        plugin.getConfig().addDefault("spawn-protection-damage", true);
        plugin.getConfig().options().copyDefaults(true);
        plugin.saveConfig();
    }

    private int radius() {
        return Math.max(0, plugin.getConfig().getInt("spawn-protection-radius", DEFAULT_RADIUS));
    }

    private boolean noDamage() {
        return plugin.getConfig().getBoolean("spawn-protection-damage", true);
    }

    /** Checks blocks against one snapshot of the centre and radius. */
    private record Zone(Location center, long radiusSq) {
        boolean contains(Location l) {
            if (l.getWorld() != center.getWorld()) return false;
            double dx = l.getBlockX() + 0.5 - center.getX();
            double dz = l.getBlockZ() + 0.5 - center.getZ();
            return dx * dx + dz * dz <= radiusSq;
        }

        boolean contains(Block b) {
            return contains(b.getLocation());
        }
    }

    /** Null when protection is off. */
    private Zone zone() {
        int r = radius();
        return r == 0 ? null : new Zone(spawn.spot(), (long) r * r);
    }

    private boolean protectedAt(Location l) {
        Zone z = zone();
        return z != null && z.contains(l);
    }

    /** Cancels for players who can't build at spawn, with a hint in the action bar. */
    private void denyPlayer(Player p, Location at, Cancellable event) {
        if (p == null || p.hasPermission("frostonia.spawn.build") || !protectedAt(at)) return;
        event.setCancelled(true);
        p.sendActionBar(Component.text("Spawn is protected", NamedTextColor.RED));
    }

    // ---------------------------------------------------------------- players

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent e) {
        denyPlayer(e.getPlayer(), e.getBlock().getLocation(), e);
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent e) {
        denyPlayer(e.getPlayer(), e.getBlock().getLocation(), e);
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onBucketEmpty(PlayerBucketEmptyEvent e) {
        denyPlayer(e.getPlayer(), e.getBlock().getLocation(), e);
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onBucketFill(PlayerBucketFillEvent e) {
        denyPlayer(e.getPlayer(), e.getBlockClicked().getLocation(), e);
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onHangingPlace(HangingPlaceEvent e) {
        denyPlayer(e.getPlayer(), e.getEntity().getLocation(), e);
    }

    /** Trampling farmland. */
    @EventHandler(priority = EventPriority.LOW)
    public void onTrample(PlayerInteractEvent e) {
        if (e.getAction() == Action.PHYSICAL && e.getClickedBlock() != null
            && e.getClickedBlock().getType().name().equals("FARMLAND")) {
            denyPlayer(e.getPlayer(), e.getClickedBlock().getLocation(), e);
        }
    }

    // ---------------------------------------------------------------- no damage to players at spawn

    /** Players at spawn can't be hurt (except the void and /kill, so nobody gets stuck). */
    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onDamage(org.bukkit.event.entity.EntityDamageEvent e) {
        if (!(e.getEntity() instanceof Player p) || !noDamage()) return;
        var cause = e.getCause();
        if (cause == org.bukkit.event.entity.EntityDamageEvent.DamageCause.VOID
            || cause == org.bukkit.event.entity.EntityDamageEvent.DamageCause.KILL) return;
        if (protectedAt(p.getLocation())) e.setCancelled(true);
    }

    /** …and can't attack players outside it from the safety of spawn. */
    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onAttack(org.bukkit.event.entity.EntityDamageByEntityEvent e) {
        if (!(e.getEntity() instanceof Player) || !noDamage()) return;
        Entity attacker = e.getDamager();
        if (attacker instanceof Projectile proj && proj.getShooter() instanceof Entity shooter) attacker = shooter;
        if (attacker instanceof Player p && protectedAt(p.getLocation())) {
            e.setCancelled(true);
            p.sendActionBar(Component.text("No fighting from spawn", NamedTextColor.RED));
        }
    }

    // ---------------------------------------------------------------- explosions, fire, mobs, flow

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onEntityExplode(EntityExplodeEvent e) {
        Zone z = zone();
        if (z != null) e.blockList().removeIf(z::contains);
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onBlockExplode(BlockExplodeEvent e) { // beds, respawn anchors
        Zone z = zone();
        if (z != null) e.blockList().removeIf(z::contains);
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onBurn(BlockBurnEvent e) {
        if (protectedAt(e.getBlock().getLocation())) e.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onIgnite(BlockIgniteEvent e) {
        if (!protectedAt(e.getBlock().getLocation())) return;
        Player p = e.getPlayer();
        if (p != null && p.hasPermission("frostonia.spawn.build")) return; // ops lighting a fireplace
        e.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onSpread(BlockSpreadEvent e) { // fire spreading
        if (e.getNewState().getType().name().contains("FIRE") && protectedAt(e.getBlock().getLocation())) e.setCancelled(true);
    }

    /** Endermen, withers, ravagers, falling blocks landing, silverfish… */
    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onEntityChangeBlock(EntityChangeBlockEvent e) {
        if (!protectedAt(e.getBlock().getLocation())) return;
        if (e.getEntity() instanceof Player p) {
            denyPlayer(p, e.getBlock().getLocation(), e);
        } else if (!(e.getEntity() instanceof org.bukkit.entity.FallingBlock)) { // let sand/gravel land
            e.setCancelled(true);
        }
    }

    /** Item frames, paintings: not by explosions or by players who can't build. */
    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onHangingBreak(HangingBreakEvent e) {
        if (!protectedAt(e.getEntity().getLocation())) return;
        if (e instanceof HangingBreakByEntityEvent by) {
            Entity remover = by.getRemover();
            if (remover instanceof Projectile proj && proj.getShooter() instanceof Entity shooter) remover = shooter;
            if (remover instanceof Player p && p.hasPermission("frostonia.spawn.build")) return;
            e.setCancelled(true);
            if (remover instanceof Player p) p.sendActionBar(Component.text("Spawn is protected", NamedTextColor.RED));
            return;
        }
        if (e.getCause() == HangingBreakEvent.RemoveCause.EXPLOSION) e.setCancelled(true);
    }

    /** Pistons outside can't push or pull blocks into or out of spawn. */
    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onPistonExtend(BlockPistonExtendEvent e) {
        piston(e.getBlock(), e.getBlocks(), e.getDirection(), e);
    }

    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onPistonRetract(BlockPistonRetractEvent e) {
        piston(e.getBlock(), e.getBlocks(), e.getDirection(), e);
    }

    private void piston(Block piston, List<Block> moved, org.bukkit.block.BlockFace dir, Cancellable e) {
        Zone z = zone();
        if (z == null || z.contains(piston)) return; // pistons inside spawn were placed by ops
        for (Block b : moved) {
            if (z.contains(b) || z.contains(b.getRelative(dir))) {
                e.setCancelled(true);
                return;
            }
        }
    }

    /** Lava and water poured outside can't flow in. */
    @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
    public void onFlow(BlockFromToEvent e) {
        Zone z = zone();
        if (z != null && z.contains(e.getToBlock()) && !z.contains(e.getBlock())) e.setCancelled(true);
    }

    // ---------------------------------------------------------------- /spawnprotect

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (args.length == 0) {
            int r = radius();
            Location c = spawn.spot();
            sender.sendMessage(Component.text(r == 0 ? "Spawn protection is off. Turn it on with /spawnprotect <radius>, e.g. /spawnprotect 200."
                : "Spawn is protected for " + r + " blocks around " + c.getBlockX() + " " + c.getBlockY() + " " + c.getBlockZ()
                + " (any height)" + (noDamage() ? ", and players there can't be hurt" : "")
                + ". Change it with /spawnprotect <radius>, /spawnprotect off, or /spawnprotect damage on|off.", NamedTextColor.AQUA));
            return true;
        }
        if (args[0].equalsIgnoreCase("damage")) {
            if (args.length < 2 || !List.of("on", "off").contains(args[1].toLowerCase(Locale.ROOT))) {
                sender.sendMessage(Component.text("Players at spawn are " + (noDamage() ? "safe from all damage" : "not protected from damage")
                    + ". Change it with /spawnprotect damage on|off.", NamedTextColor.AQUA));
                return true;
            }
            boolean on = args[1].equalsIgnoreCase("on");
            plugin.getConfig().set("spawn-protection-damage", on);
            plugin.saveConfig();
            plugin.getLogger().info(sender.getName() + " turned spawn damage protection " + (on ? "on" : "off"));
            sender.sendMessage(Component.text(on ? "Players can't be hurt at spawn now." : "Players can be hurt at spawn again.", NamedTextColor.GREEN));
            return true;
        }
        int r;
        if (args[0].equalsIgnoreCase("off")) {
            r = 0;
        } else {
            try {
                r = Integer.parseInt(args[0]);
            } catch (NumberFormatException ex) {
                r = -1;
            }
            if (r < 1 || r > 10_000) {
                sender.sendMessage(Component.text("Give a radius in blocks (1 to 10000), or off.", NamedTextColor.RED));
                return true;
            }
        }
        plugin.getConfig().set("spawn-protection-radius", r);
        plugin.saveConfig();
        plugin.getLogger().info(sender.getName() + " set spawn protection to " + (r == 0 ? "off" : r + " blocks"));
        sender.sendMessage(Component.text(r == 0 ? "Spawn protection is off." : "Spawn is now protected for " + r + " blocks around the spawn point.", NamedTextColor.GREEN));
        return true;
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        if (args.length == 2 && args[0].equalsIgnoreCase("damage")) return List.of("on", "off");
        return args.length == 1
            ? List.of("200", "100", "50", "off", "damage").stream().filter(o -> o.startsWith(args[0].toLowerCase(Locale.ROOT))).toList()
            : List.of();
    }
}
