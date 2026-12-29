// Everything you might want to tweak lives here.
export const CONFIG = {
  // --- site & branding --------------------------------------------------------
  siteName: 'MusiShine',
  siteUrl: 'https://music.onucloudsecure.dpdns.org',
  version: '2.0.0',

  // --- music library (JioSaavn API / sunoapi) ---------------------------------
  // Your deployed API (must end with /api)
  apiBase: 'https://sunoapi-indol.vercel.app/api',

  // Live editorial playlists (verified working on sunoapi; dynamic search fallback exists if any ID changes)
  charts: {
    instaViral: { id: '1223482895', title: 'Insta Trending Viral Hits', short: 'Insta Viral', tag: 'Insta Viral', query: 'insta trending viral hits', badge: 'Reels Hot', color: 'linear-gradient(135deg,#f52fa8,#ff7b3b)' },
    hindiViral: { id: '158220028', title: 'Hindi Viral Hits', short: 'Hindi Viral', tag: 'Reels Hindi', query: 'hindi viral hits', badge: 'Viral', color: 'linear-gradient(135deg,#7d41fd,#f52fa8)' },
    desiDance: { id: '1202559627', title: 'Viral Desi Dance Hits', short: 'Desi Dance', tag: 'Desi Dance', query: 'viral desi dance hits', badge: 'Dance', color: 'linear-gradient(135deg,#ff5e62,#fca023)' },
    punjabiViral: { id: '85644102', title: 'Punjabi Viral Hits', short: 'Punjabi Viral', tag: 'Punjabi Viral', query: 'punjabi viral hits', badge: 'Punjabi', color: 'linear-gradient(135deg,#00b09b,#96c93d)' },
    viralNation: { id: '902306817', title: 'Viral Nation', short: 'Global Viral', tag: 'Global Viral', query: 'viral nation', badge: 'Global', color: 'linear-gradient(135deg,#4f46e5,#06b6d4)' },
    indiaTop50: { id: '1134543272', title: 'Hindi: India Superhits Top 50', short: 'India Top 50', tag: 'Top 50', query: 'india superhits top 50', badge: 'Top 50', color: 'linear-gradient(135deg,#7d41fd,#a855f7 60%,#ec4899)' },
    trendingIndia: { id: '1297282877', title: 'Trending Songs India 2026', short: 'Trending India', tag: 'Trending', query: 'trending songs india 2026', badge: 'Trending', color: 'linear-gradient(135deg,#f52fa8,#7d41fd)' },
    chartbusters: { id: '1302009764', title: 'Chartbusters 2026 - Hindi', short: 'Chartbusters', tag: 'Chartbusters', query: 'chartbusters 2026 hindi', badge: 'Charts', color: 'linear-gradient(135deg,#ec4899,#f97316)' },
    nowTrending: { id: '47599074', title: 'Now Trending', short: 'Now Trending', tag: 'Now Trending', query: 'now trending hindi', badge: 'Live', color: 'linear-gradient(135deg,#8b5cf6,#3b82f6)' },
    trendingPunjabi: { id: '1265052337', title: 'Trending Punjabi', short: 'Punjabi Top', tag: 'Punjabi', query: 'trending punjabi', badge: 'Punjabi', color: 'linear-gradient(135deg,#10b981,#f59e0b)' },
    intlTop50: { id: '1134595537', title: 'International Top 50', short: 'Global Top 50', tag: 'English', query: 'international india superhits top 50', badge: 'Global', color: 'linear-gradient(135deg,#0ea5e9,#6366f1)' },
    taazaTunes: { id: '6689255', title: 'Taaza Tunes', short: 'New Releases', tag: 'New', query: 'taaza tunes hindi', badge: 'New', color: 'linear-gradient(135deg,#f43f5e,#fb923c)' },
    bestOf2026: { id: '1329959090', title: 'Best Of 2026', short: 'Best of 2026', tag: 'Best 2026', query: 'best of 2026 hindi', badge: '2026', color: 'linear-gradient(135deg,#eab308,#ef4444)' },
    romantic2026: { id: '1302033575', title: 'Romantic Hits 2026', short: 'Romantic', tag: 'Romantic', query: 'romantic hits 2026 hindi', badge: 'Love', color: 'linear-gradient(135deg,#e11d48,#c026d3)' },
    dance2026: { id: '1302010191', title: 'Dance Hits 2026', short: 'Party & Dance', tag: 'Party', query: 'dance hits 2026 hindi', badge: 'Party', color: 'linear-gradient(135deg,#f97316,#ec4899)' },
    lofiChill: { id: '1079336813', title: 'Chill Maaro: Lo-Fi Mix', short: 'Lo-Fi Chill', tag: 'Lo-Fi', query: 'chill maaro lofi mix', badge: 'Chill', color: 'linear-gradient(135deg,#334155,#7d41fd)' },
  },

  // Order used in the Charts page tabs & home carousel
  trendingChartKeys: [
    'indiaTop50', 'instaViral', 'trendingIndia', 'chartbusters',
    'hindiViral', 'desiDance', 'trendingPunjabi', 'punjabiViral',
    'intlTop50', 'viralNation', 'taazaTunes', 'bestOf2026',
    'romantic2026', 'dance2026', 'lofiChill', 'nowTrending',
  ],

  // Fallback queries when chart API is temporarily unreachable
  randomQueries: [
    'arijit singh', 'latest hindi songs', 'punjabi hits', 'romantic hindi songs',
    'party songs', 'diljit dosanjh', 'shreya ghoshal', 'a r rahman',
    'lofi hindi', 'english pop hits', 'atif aslam', 'sufi songs',
    'badshah', 'karan aujla', 'anirudh', 'jubin nautiyal',
  ],

  // Trending quick search chips & mood browse tiles
  trendingSearches: [
    'Insta Viral', 'Saiyaara', 'Arijit Singh', 'Diljit Dosanjh',
    'Tu Mil Jaaye', 'Punjabi Hits', 'Lo-Fi Chill', 'Shreya Ghoshal',
    'English Pop', 'Karan Aujla',
  ],

  moods: [
    { key: 'all', label: 'All', chart: 'trendingIndia', grad: 'linear-gradient(135deg,#7d41fd,#f52fa8)' },
    { key: 'insta', label: 'Insta Viral', chart: 'instaViral', grad: 'linear-gradient(135deg,#f52fa8,#ff7b3b)' },
    { key: 'trending', label: 'Top 50', chart: 'indiaTop50', grad: 'linear-gradient(135deg,#7c3aed,#ec4899)' },
    { key: 'hindi', label: 'Hindi Hits', chart: 'chartbusters', grad: 'linear-gradient(135deg,#ec4899,#f97316)' },
    { key: 'punjabi', label: 'Punjabi', chart: 'trendingPunjabi', grad: 'linear-gradient(135deg,#10b981,#f59e0b)' },
    { key: 'english', label: 'English', chart: 'intlTop50', grad: 'linear-gradient(135deg,#0ea5e9,#6366f1)' },
    { key: 'romantic', label: 'Romantic', chart: 'romantic2026', grad: 'linear-gradient(135deg,#e11d48,#c026d3)' },
    { key: 'party', label: 'Party', chart: 'dance2026', grad: 'linear-gradient(135deg,#f97316,#ef4444)' },
    { key: 'lofi', label: 'Lo-Fi Chill', chart: 'lofiChill', grad: 'linear-gradient(135deg,#334155,#7d41fd)' },
  ],

  home: { type: 'playlist', seokey: '1134543272', limit: 50 },

  // --- audio & playback -------------------------------------------------------
  quality: 'high',               // 'low' (96kbps) | 'medium' (160kbps) | 'high' (320kbps)
  searchLimit: 20,               // results per search (API max ~25)
  searchDebounceMs: 220,         // real-time typing debounce
  crossfadeSec: 3,               // smooth track transition seconds (0 = off)
  autoplayRadio: true,           // auto-queue similar songs matched to listener taste

  // --- legacy sounds ----------------------------------------------------------
  hornSrc: 'sounds/horn.mp3',
  hornVolume: 1,

  // --- player -----------------------------------------------------------------
  defaultSubtitle: 'MusiShine',
  defaultMusicVolume: 1,
  musicBoost: 1,                 // 1 = off (safe for direct mp4/mp3 streams without CORS)

  // --- accounts (Firebase Auth + Firestore; public web config) ----------------
  firebase: {
    apiKey: 'AIzaSyDyLYKJH_mrJBsupG0Jrf-n6ZOpktR5_rQ',
    authDomain: 'musishine-6761d.firebaseapp.com',
    projectId: 'musishine-6761d',
    storageBucket: 'musishine-6761d.firebasestorage.app',
    messagingSenderId: '934720126008',
    appId: '1:934720126008:web:79e9f562a268cf6d653acd',
  },
};
