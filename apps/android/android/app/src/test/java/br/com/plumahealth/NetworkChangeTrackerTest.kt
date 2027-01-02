package br.com.plumahealth

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NetworkChangeTrackerTest {
    @Test
    fun emitsImmediatelyOnFirstConnectAfterStartingOffline() {
        val tracker = NetworkChangeTracker<String>()
        tracker.reset(null, 0)

        assertTrue(tracker.onCapabilitiesChanged("wifi-1", 1))
        assertFalse(tracker.onCapabilitiesChanged("wifi-1", 1))
    }

    @Test
    fun suppressesMatchingInitialSnapshotWhenStartingOnline() {
        val tracker = NetworkChangeTracker<String>()
        tracker.reset("wifi-1", 1)

        assertFalse(tracker.onCapabilitiesChanged("wifi-1", 1))
        assertTrue(tracker.onCapabilitiesChanged("wifi-1", 1 or 4))
        assertFalse(tracker.onCapabilitiesChanged("wifi-1", 1 or 4))
    }

    @Test
    fun detectsNetworkSwitchLossAndReconnect() {
        val tracker = NetworkChangeTracker<String>()
        tracker.reset("wifi-1", 1)

        assertTrue(tracker.onCapabilitiesChanged("cell-2", 2))
        assertFalse(tracker.onLost("wifi-1"))
        assertTrue(tracker.onLost("cell-2"))
        assertFalse(tracker.onLost("cell-2"))
        assertTrue(tracker.onCapabilitiesChanged("wifi-3", 1))
    }
}
