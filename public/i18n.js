// The app's own words are in lang/, one file to a language. What Arji says about a form comes from Gemini.

export const LANGUAGES = [
  ['gu', 'ગુજરાતી'], ['hi', 'हिन्दी'], ['en', 'English'], ['mr', 'मराठी'], ['bn', 'বাংলা'], ['ta', 'தமிழ்'], ['te', 'తెలుగు'],
  ['ur', 'اردو'], ['es', 'Español'], ['pt', 'Português'], ['ar', 'العربية'], ['sw', 'Kiswahili'], ['vi', 'Tiếng Việt'],
];

export const isRightToLeft = (code) => code === 'ur' || code === 'ar';

/** @param {string} code @returns {Promise<Record<string, any>>} */
export const textFor = async (code) => (await import(`./lang/${code}.js`)).default;
