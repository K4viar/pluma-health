package br.com.plumahealth

/**
 * Tracks the active default network token and transport bitmask, seeded with the
 * current OS snapshot at registration time so:
 * - Starting or resuming online suppresses the matching initial Android callback;
 * - Starting or resuming offline (initialToken == null) immediately reports the
 *   first real network reconnection;
 * - Changing networks, changing transports, or losing the active network reports a change.
 */
internal class NetworkChangeTracker<T>(
    initialToken: T? = null,
    initialTransports: Int = 0,
) {
    private var activeToken: T? = initialToken
    private var activeTransports: Int = if (initialToken != null) initialTransports else 0

    fun reset(initialToken: T? = null, initialTransports: Int = 0) {
        activeToken = initialToken
        activeTransports = if (initialToken != null) initialTransports else 0
    }

    fun onCapabilitiesChanged(token: T, transports: Int): Boolean {
        if (activeToken == token && activeTransports == transports) return false
        activeToken = token
        activeTransports = transports
        return true
    }

    fun onLost(token: T): Boolean {
        if (activeToken != token) return false
        activeToken = null
        activeTransports = 0
        return true
    }
}
