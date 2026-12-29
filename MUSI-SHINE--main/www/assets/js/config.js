// MusiShine configuration (v14)
export const CONFIG = {
  // --- music library (JioSaavn API) -------------------------------------------
  // Must end with /api
  apiBase: 'https://sunoapi-indol.vercel.app/api',

  // Default Home feed config
  home: { type: 'random', language: 'hi', limit: 40 },

  // Mixed into 'Made For You' when user has little/no listening history yet
  randomQueries: [
    'trending hindi songs 2026', 'arijit singh', 'punjabi hits 2026', 'anuv jain',
    'karan aujla', 'diljit dosanjh', 'romantic hindi songs', 'shreya ghoshal',
    'talwiinder', 'lofi hindi', 'party songs bollywood', 'english pop hits',
    'a r rahman', 'atif aslam', 'sufi songs', '90s bollywood',
  ],
  randomMixes: 2,

  // Instagram Reels & Social Viral Quick Picks (resolved live via JioSaavn API)
  instaViral: {
    all: [
      'Bairan Banjaare',
      'Kalyani Remix Shreya Ghoshal',
      'Jaiye Sajana Dhurandhar',
      'Gehra Hua Arijit Singh',
      'Shaky Sanju Rathod',
      'Arz Kiya Hai Anuv Jain',
      'PASSO BEM SOLTO ATLXS',
      'Sahiba Aditya Rikhari',
    ],
    hindi: [
      'Bairan Banjaare',
      'Gehra Hua Arijit Singh',
      'Lutt Le Gaya Shashwat Sachdev',
      'Dil Lagana Mana Tha',
      'Dilruba Dilnasheen Rito Riba',
      'Mahiya Badshah Shreya Ghoshal',
      'Arz Kiya Hai Anuv Jain',
      'Saiyaara Faheem Abdullah',
    ],
    punjabi: [
      'Jaiye Sajana Satinder Sartaaj',
      'Sheesha Mitta Ror',
      'Softly Karan Aujla',
      'Wavy Karan Aujla',
      'Haseen Talwiinder',
      'Suniyan Suniyan Juss',
      'California Love Cheema Y',
      'Born to Shine Diljit Dosanjh',
    ],
    global: [
      'PASSO BEM SOLTO ATLXS',
      'blue yung kai',
      'APT ROSE Bruno Mars',
      'Die With A Smile Lady Gaga',
      'Pretty Little Baby Connie Francis',
      'Gata Only FloyyMenor',
      'End of Beginning Djo',
      'Starboy The Weeknd',
    ],
  },

  // Trending search chips shown in Search page before typing
  trendingSearches: [
    'Bairan',
    'Arz Kiya Hai',
    'Gehra Hua',
    'Karan Aujla',
    'Shaky',
    'Diljit Dosanjh',
    'Saiyaara',
    'Talwiinder',
    'Arijit Singh',
    'Sahiba',
  ],

  quality: 'high',               // stream quality: 'low' | 'medium' | 'high'
  searchLimit: 18,               // results per search (API max is 25)
  searchDebounceMs: 260,         // real-time search debounce

  // --- player --------------------------------------------------------------
  defaultSubtitle: 'MusiShine',
  defaultMusicVolume: 1,
  musicBoost: 1,                 // 1 = off; >1 only works if CDN allows CORS
  autoplay: true,                // smart taste-based autoplay radio
  crossfade: true,               // smooth fade in/out transitions
  fadeMs: 280,                   // audio fade transition duration (ms)

  // --- accounts (optional) -------------------------------------------------
  // Firebase web config (public values; real protection = Firestore rules).
  firebase: {
    apiKey: 'AIzaSyDyLYKJH_mrJBsupG0Jrf-n6ZOpktR5_rQ',
    authDomain: 'musishine-6761d.firebaseapp.com',
    projectId: 'musishine-6761d',
    storageBucket: 'musishine-6761d.firebasestorage.app',
    messagingSenderId: '934720126008',
    appId: '1:934720126008:web:79e9f562a268cf6d653acd',
  },
};
