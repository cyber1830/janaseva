import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from './locales/en.json'
import hi from './locales/hi.json'

function getPreferredLanguage() {
  try {
    return localStorage.getItem('janaseva-language') === 'hi' ? 'hi' : 'en'
  } catch (error) {
    console.warn('Could not read the saved language preference; using English.', error)
    return 'en'
  }
}

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, hi: { translation: hi } },
  lng: getPreferredLanguage(),
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
})

export default i18n
