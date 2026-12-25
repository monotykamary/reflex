package dev.reflex.phone.ui

import org.junit.Assert.*
import org.junit.Test

class FeedReadingTest {
    private fun post(id: String, fresh: Boolean = true) = FeedItemModel(id, "update", priority = fresh)

    @Test fun historyAndRefreshDoNotCountAsArrivals() {
        val start = FeedReading(listOf(post("a"), post("b")))
        val snapshot = listOf(post("c"), post("b"), post("a"), post("old", false))
        val next = start.refresh(snapshot, 1)
        assertEquals(listOf("c", "a", "b", "old"), next.posts.map { it.id })
        assertEquals(setOf("c"), next.arrivals)
        assertEquals(next, next.refresh(snapshot, 2))
        assertTrue(start.refresh(snapshot, 0).arrivals.isEmpty())
        assertTrue(next.refresh(snapshot.drop(1), 2).arrivals.isEmpty())
    }
}
