package app.glimpse.mobile;

import org.junit.Test;
import static org.junit.Assert.*;

public class TrimRangeTest {
    @Test public void exactStartAndEnd() {
        TrimRange r = new TrimRange(64200, 100, 322, 20);
        assertEquals(32200L, r.startMs());
        assertEquals(34200L, r.endMs());
        r.move(r.start + 1);
        assertEquals(32300L, r.startMs());
        r.move(800);
        assertEquals(64200L, r.endMs());
        r.resize(999);
        assertEquals(100, r.length);
        assertEquals(542, r.start);
        r.move(-10);
        assertEquals(0, r.start);
    }

    @Test public void edgesKeepTheOppositeEndpoint() {
        TrimRange r = new TrimRange(64200, 100, 322, 20);
        r.trim(true, 300);
        assertEquals(342, r.end());
        r.trim(false, 475);
        assertEquals(300, r.start);
        assertEquals(400, r.end());
        r.trim(true, 499);
        assertEquals(395, r.start);
        r.trim(false, 0);
        assertEquals(400, r.end());
        r.move(620);
        r.trim(false, 700);
        assertEquals(642, r.end());
        assertEquals(620, r.start);
    }

    @Test public void shortAndLongClips() {
        TrimRange r = new TrimRange(733, 100, -1, 10);
        assertEquals(0, r.start);
        assertEquals(7, r.length);
        r.resize(0);
        assertEquals(5, r.length);
        r = new TrimRange(3600000, 360000, -1, 10);
        assertEquals(7200, r.start);
        r.resize(36000);
        assertEquals(0, r.start);
    }

    @Test(expected = IllegalArgumentException.class)
    public void rejectsSubMinimum() { new TrimRange(400, 100, 0, 10); }
}
