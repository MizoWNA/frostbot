package net.frostonia.bridge;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.TextComponent;
import net.kyori.adventure.text.TranslatableComponent;
import net.kyori.adventure.text.TranslationArgument;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.potion.PotionEffectType;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;

/**
 * A killer who is invisible stays anonymous: their name in the death message (chat, death screen
 * and, through {@link Frostonia}, Discord) is swapped for scrambled letters. The console keeps
 * the real name for moderation.
 */
final class InvisKill implements Listener {
    private static final String LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

    private final SecureRandom random = new SecureRandom();
    private final JavaPlugin plugin;

    InvisKill(JavaPlugin plugin) {
        this.plugin = plugin;
    }

    // Before the Discord bridge reads the message at MONITOR.
    @EventHandler(priority = EventPriority.HIGH)
    public void onDeath(PlayerDeathEvent event) {
        Player victim = event.getPlayer();
        Player killer = victim.getKiller();
        Component message = event.deathMessage();
        if (killer == null || killer.equals(victim) || message == null
            || !killer.hasPotionEffect(PotionEffectType.INVISIBILITY)) return;

        // Fixed length, so it doesn't hint at whose name it was. Random letters underneath,
        // because obfuscated text is still readable by modded clients and in logs.
        StringBuilder jumble = new StringBuilder();
        for (int i = 0; i < 10; i++) jumble.append(LETTERS.charAt(random.nextInt(LETTERS.length())));
        Component mask = Component.text(jumble.toString()).decorate(TextDecoration.OBFUSCATED);

        Component hidden = message instanceof TranslatableComponent t
            ? hide(t, killer.getName(), mask)
            : Component.text(victim.getName() + " was killed by ").append(mask);
        event.deathMessage(hidden);
        event.deathScreenMessageOverride(hidden);
        plugin.getLogger().info("Invisible kill: " + killer.getName() + " killed " + victim.getName());
    }

    /** Replaces every argument naming the killer whole, so its hover (name and UUID) goes too. */
    private static Component hide(TranslatableComponent message, String name, Component mask) {
        List<Component> args = new ArrayList<>();
        for (TranslationArgument arg : message.arguments()) {
            Component c = arg.asComponent();
            args.add(mentions(c, name) ? mask : c);
        }
        return message.arguments(args);
    }

    private static boolean mentions(Component c, String name) {
        if (c instanceof TextComponent t && t.content().contains(name)) return true;
        if (c instanceof TranslatableComponent t
            && t.arguments().stream().anyMatch(a -> mentions(a.asComponent(), name))) return true;
        return c.children().stream().anyMatch(child -> mentions(child, name));
    }
}
