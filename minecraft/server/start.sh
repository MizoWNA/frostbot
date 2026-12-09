#!/bin/sh
# Starts the Matchbox server via its systemd user service (m4tchbox.service, enabled at boot).
#   Stop:    systemctl --user stop m4tchbox   (or RCON "stop"; a clean stop is not auto-restarted)
#   Status:  systemctl --user status m4tchbox
#   Log:     /tmp/m4tchbox-server.log   PID: /tmp/m4tchbox-server.pid
# Truncate the log first so callers waiting for "Done (" don't match the previous run.
: > /tmp/m4tchbox-server.log
systemctl --user start m4tchbox
echo "Server started (m4tchbox.service), log: /tmp/m4tchbox-server.log"
