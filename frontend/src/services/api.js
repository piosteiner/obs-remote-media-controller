import axios from 'axios'
import { getApiKey, clearApiKey } from './auth'
import { isDemo } from '../demo/mode'
import { demoAdapter } from '../demo/server'

// Get backend API URL from environment or default to proxy in dev
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api'

// Create axios instance with base configuration
const api = axios.create({
  baseURL: import.meta.env.PROD 
    ? `${API_BASE_URL}/api`
    : '/api',
  timeout: 10000,
  // the demo: answered in this browser, nothing sent (demo/server.js)
  ...(isDemo() ? { adapter: demoAdapter } : {}),
  headers: {
    'Content-Type': 'application/json',
  },
})

// Request interceptor
api.interceptors.request.use(
  (config) => {
    const key = getApiKey()
    if (key) {
      config.headers['X-API-Key'] = key
    }
    return config
  },
  (error) => {
    return Promise.reject(error)
  }
)

// Response interceptor
api.interceptors.response.use(
  (response) => {
    return response.data
  },
  (error) => {
    if (error.response?.status === 401) {
      // Key missing or changed on the server: ask for it again
      clearApiKey()
      return Promise.reject(error.response.data)
    } else if (error.response) {
      // Server responded with error
      console.error('API Error:', error.response.data)
      return Promise.reject(error.response.data)
    } else if (error.request) {
      // Request made but no response
      console.error('Network Error:', error.request)
      return Promise.reject({ message: 'Network error. Please check your connection.' })
    } else {
      // Something else happened
      console.error('Error:', error.message)
      return Promise.reject({ message: error.message })
    }
  }
)

// API methods
export const slotsAPI = {
  getAll: () => api.get('/slots'),
  get: (slotId) => api.get(`/slots/${slotId}`),
  update: (slotId, data) => api.put(`/slots/${slotId}`, data),
  clear: (slotId) => api.delete(`/slots/${slotId}`),
}

export const scenesAPI = {
  getAll: () => api.get('/scenes'),
  get: (id) => api.get(`/scenes/${id}`),
  create: (data) => api.post('/scenes', data),
  update: (id, data) => api.put(`/scenes/${id}`, data),
  delete: (id) => api.delete(`/scenes/${id}`),
  load: (id) => api.post(`/scenes/${id}/load`),
  capture: (id) => api.post(`/scenes/${id}/capture`),
}

export const imagesAPI = {
  getAll: (params) => api.get('/images', { params }),
  get: (id) => api.get(`/images/${id}`),
  upload: (file) => {
    const formData = new FormData()
    formData.append('image', file)
    return api.post('/images/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      // Uploads on slow connections take longer than the default 10s; timing out
      // client-side while the server still saves the image made it look lost
      timeout: 120000,
    })
  },
  addUrl: (url, name) => api.post('/images/url', { url, name }),
  update: (id, data) => api.put(`/images/${id}`, data),
  delete: (id) => api.delete(`/images/${id}`),
}

const trackRef = (t) => (t.upload ? { trackId: t.id } : { url: t.videoId, title: t.title, start: t.start, end: t.end })

// one of the two players (shared/player.mjs DECKS)
const deckAPI = (base) => ({
  get: () => api.get(base),
  load: (url, title) => api.post(`${base}/load`, { url, title }),
  // a track of the library: an uploaded one by its id (its trim is the server's), a link with its trim
  loadTrack: (t) => api.post(`${base}/load`, trackRef(t)),
  queueTrack: (t) => api.post(`${base}/queue`, trackRef(t)),
  play: () => api.post(`${base}/play`),
  pause: () => api.post(`${base}/pause`),
  seek: (position) => api.post(`${base}/seek`, { position }),
  next: () => api.post(`${base}/next`),
  stop: () => api.post(`${base}/stop`),
  setRepeat: (mode) => api.put(`${base}/repeat`, { mode }),
  queueAdd: (url, title) => api.post(`${base}/queue`, { url, title }),
  queuePlay: (id) => api.post(`${base}/queue/${id}/play`),
  queueMove: (id, direction) => api.post(`${base}/queue/${id}/move`, { direction }),
  queueRemove: (id) => api.delete(`${base}/queue/${id}`),
  queueClear: () => api.delete(`${base}/queue`),
  setVolume: (volume) => api.put(`${base}/volume`, { volume }),
})

export const playerAPI = {
  ...deckAPI('/player'),
  // the library: the Grimoire's music section (backend/src/services/musicLibrary.js)
  library: (fresh) => api.get('/player/library', { params: fresh ? { fresh: 1 } : {} }),
  save: (url, name, details = {}) => api.post('/player/saved', { url, name, ...details }),
  // a music file, or a video whose sound is taken out; onProgress(0–1)
  upload: (file, onProgress) => {
    const formData = new FormData()
    formData.append('file', file)
    return api.post('/player/uploads', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 0, // a long video on a slow connection
      onUploadProgress: (e) => { if (e.total) onProgress?.(e.loaded / e.total) },
    })
  },
  updateSaved: (id, patch) => api.put(`/player/saved/${id}`, patch),
  removeSaved: (id) => api.delete(`/player/saved/${id}`),
}

// the ambience player; the library is the same
export const ambienceAPI = { ...playerAPI, ...deckAPI('/player/ambience') }

export const systemAPI = {
  health: () => api.get('/health'),
  checkKey: (key) => api.get('/auth/check', { headers: { 'X-API-Key': key } }),
  status: () => api.get('/status'),
}

export default api
