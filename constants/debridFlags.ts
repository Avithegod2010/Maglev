/**
 * AllDebrid stays hidden (no chip on Add torrent, no row on the Debrid services page, no search entry) until its code
 * has been checked against a real account. Its engine and bridge code stay in place. Turn this on in this one place.
 * The Kotlin twin is `ShareDebrid.ALLDEBRID_SHOWN`; change both together.
 */
export const DEBRID_SHOW_ALLDEBRID = false;
