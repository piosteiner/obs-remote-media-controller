import { useState, useEffect, useRef, useMemo } from 'react'
import { Upload, Trash2, Search, Clipboard, X, Link as LinkIcon, Edit2, RotateCw, AlertCircle } from 'lucide-react'
import Header from '../components/common/Header'
import Modal from '../components/common/Modal'
import ConfirmDialog from '../components/common/ConfirmDialog'
import { useImageHoverPreview, ImageHoverPreview } from '../components/common/ImageHoverPreview'
import { imagesAPI, slotsAPI } from '../services/api'
import useStore from '../store'
import useToastStore from '../store/toast'

const QUICK_SLOTS = 20

const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp']
const MAX_UPLOAD_SIZE = 10 * 1024 * 1024 // Matches backend and nginx limit
const UPLOAD_CONCURRENCY = 3

// Run worker over items with at most `limit` in flight, keeping result order
async function runWithConcurrency(items, limit, worker) {
  const results = []
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await worker(items[index])
    }
  })
  await Promise.all(runners)
  return results
}

/**
 * Library Page - Image library management
 */
function Library() {
  const images = useStore(state => state.images)
  const setImages = useStore(state => state.setImages)
  const addImage = useStore(state => state.addImage)
  const deleteImage = useStore(state => state.deleteImage)
  
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [urlInput, setUrlInput] = useState('')
  const [showUrlInput, setShowUrlInput] = useState(false)
  const [selectedSlot, setSelectedSlot] = useState(null)
  const [showPasteArea, setShowPasteArea] = useState(false)
  const [clipboardSupported, setClipboardSupported] = useState(false)
  const [showAssignModal, setShowAssignModal] = useState(false)
  const [selectedImage, setSelectedImage] = useState(null)
  const [slotNumber, setSlotNumber] = useState('')
  // optional: also put the image into one of the slot's quick images (1–20); then "show now" is a choice
  const [quickNumber, setQuickNumber] = useState('')
  const [showNow, setShowNow] = useState(true)
  const [slotQuick, setSlotQuick] = useState([]) // the chosen slot's quick images, to name what would be replaced
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [imageToDelete, setImageToDelete] = useState(null)
  const [showRenameModal, setShowRenameModal] = useState(false)
  const [imageToRename, setImageToRename] = useState(null)
  const [newImageName, setNewImageName] = useState('')
  const [pendingUploads, setPendingUploads] = useState([])
  const [isDragging, setIsDragging] = useState(false)
  const fileInputRef = useRef(null)
  const { bind: bindPreview, preview } = useImageHoverPreview()
  const pasteAreaRef = useRef(null)

  // Helper function to format file sizes
  const formatFileSize = (bytes) => {
    if (!bytes) return 'Unknown'
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }

  // Helper function to calculate savings
  const getSavingsInfo = (image) => {
    if (!image.originalSize || !image.size) return null
    const savings = image.originalSize - image.size
    if (savings <= 0) return null // Original was kept (or conversion grew it)
    const percentage = Math.round((savings / image.originalSize) * 100)
    return { savings, percentage }
  }

  useEffect(() => {
    loadImages()
  }, [])

  // Check if clipboard API is supported
  useEffect(() => {
    setClipboardSupported(
      typeof navigator !== 'undefined' && 
      navigator.clipboard && 
      typeof navigator.clipboard.read === 'function'
    )
  }, [])

  // Handle paste event
  useEffect(() => {
    const handlePaste = async (e) => {
      if (!showPasteArea) return
      
      e.preventDefault()
      const items = e.clipboardData?.items
      
      if (!items) return
      
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
          const blob = items[i].getAsFile()
          if (blob) {
            const file = new File([blob], `pasted-${Date.now()}.png`, { type: blob.type })
            await uploadFile(file)
            setShowPasteArea(false)
            return
          }
        }
      }
      
      useToastStore.getState().warning('No image found in clipboard. Please copy an image first.')
    }

    if (showPasteArea && pasteAreaRef.current) {
      pasteAreaRef.current.addEventListener('paste', handlePaste)
      pasteAreaRef.current.focus()
      
      return () => {
        pasteAreaRef.current?.removeEventListener('paste', handlePaste)
      }
    }
  }, [showPasteArea])

  const loadImages = async () => {
    try {
      setLoading(true)
      const result = await imagesAPI.getAll()
      if (result.success) {
        setImages(result.data.images)
      }
    } catch (error) {
      console.error('Failed to load images:', error)
      useToastStore.getState().error('Failed to load images from library')
    } finally {
      setLoading(false)
    }
  }

  const removePending = (key) => {
    setPendingUploads(prev => {
      const item = prev.find(p => p.key === key)
      if (item) URL.revokeObjectURL(item.preview)
      return prev.filter(p => p.key !== key)
    })
  }

  // Upload one pending item; its placeholder tile is replaced by the real image on success
  const uploadPending = async (item) => {
    setPendingUploads(prev => prev.map(p => p.key === item.key ? { ...p, failed: false } : p))
    try {
      const result = await imagesAPI.upload(item.file)
      if (!result.success) throw new Error('Upload rejected')
      addImage(result.data)
      removePending(item.key)
      return result.data
    } catch (error) {
      console.error(`Failed to upload ${item.name}:`, error)
      setPendingUploads(prev => prev.map(p => p.key === item.key ? { ...p, failed: true } : p))
      return null
    }
  }

  // Common upload logic for the file picker, drag & drop and clipboard paste
  const uploadFiles = async (fileList) => {
    const files = Array.from(fileList || [])
    if (files.length === 0) return

    const valid = files.filter(f => ACCEPTED_TYPES.includes(f.type) && f.size <= MAX_UPLOAD_SIZE)
    const skipped = files.length - valid.length
    if (skipped > 0) {
      useToastStore.getState().warning(`Skipped ${skipped} file(s): only PNG, JPG, GIF or WebP up to 10 MB`)
    }
    if (valid.length === 0) return

    // Show local previews immediately, before the server has answered
    const items = valid.map(file => ({
      key: `${Date.now()}-${Math.random()}`,
      file,
      name: file.name,
      preview: URL.createObjectURL(file),
      failed: false
    }))
    setPendingUploads(prev => [...items, ...prev])

    const uploaded = (await runWithConcurrency(items, UPLOAD_CONCURRENCY, uploadPending)).filter(Boolean)
    const failedCount = items.length - uploaded.length

    if (uploaded.length > 0) {
      const originalTotal = uploaded.reduce((sum, img) => sum + (img.originalSize || 0), 0)
      const savedTotal = uploaded.reduce((sum, img) => sum + (getSavingsInfo(img)?.savings || 0), 0)
      let message = uploaded.length === 1
        ? `Image uploaded: ${uploaded[0].originalName}`
        : `Uploaded ${uploaded.length} images`
      if (savedTotal > 0 && originalTotal > 0) {
        message += ` • WebP (${Math.round((savedTotal / originalTotal) * 100)}% smaller)`
      }
      useToastStore.getState().success(message)
    }
    if (failedCount > 0) {
      useToastStore.getState().error(`${failedCount} upload(s) failed. Use retry on the red tile.`)
    }
  }

  const retryUpload = async (item) => {
    const image = await uploadPending(item)
    if (image) {
      useToastStore.getState().success(`Image uploaded: ${image.originalName}`)
    }
  }

  const uploadFile = (file) => uploadFiles([file])

  const handleUpload = (e) => {
    uploadFiles(e.target.files)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  // Drag & drop files anywhere on the page
  const uploadFilesRef = useRef(uploadFiles)
  uploadFilesRef.current = uploadFiles

  useEffect(() => {
    let depth = 0
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files')

    const onDragEnter = (e) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth++
      setIsDragging(true)
    }
    const onDragOver = (e) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (e) => {
      if (!hasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setIsDragging(false)
    }
    const onDrop = (e) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setIsDragging(false)
      uploadFilesRef.current(e.dataTransfer.files)
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  // Handle clipboard paste
  const handlePasteFromClipboard = async () => {
    try {
      setUploading(true)
      
      // Try modern Clipboard API first
      if (navigator.clipboard && navigator.clipboard.read) {
        try {
          const clipboardItems = await navigator.clipboard.read()
          
          // Find image in clipboard
          let imageFile = null
          for (const item of clipboardItems) {
            const imageType = item.types.find(type => type.startsWith('image/'))
            if (imageType) {
              const blob = await item.getType(imageType)
              imageFile = new File([blob], `clipboard-${Date.now()}.png`, { type: imageType })
              break
            }
          }

          if (!imageFile) {
            useToastStore.getState().info('No image in clipboard. Try: Copy an image, then click Paste again.')
            setUploading(false)
            return
          }

          setUploading(false)
          uploadFile(imageFile)
          return
        } catch (clipboardError) {
          console.log('Clipboard API failed, trying paste event approach:', clipboardError)
        }
      }
      
      // Fallback: Show paste area for Ctrl+V
      setShowPasteArea(true)
      useToastStore.getState().info('Click in the blue box below, then press Ctrl+V (Cmd+V on Mac) to paste.')
      setUploading(false)
      
    } catch (error) {
      console.error('Failed to paste from clipboard:', error)
      setShowPasteArea(true)
      useToastStore.getState().info('Click in the blue box below, then press Ctrl+V (Cmd+V on Mac) to paste.')
      setUploading(false)
    }
  }

  // Handle URL input
  const handleUrlSubmit = async (e) => {
    e.preventDefault()
    if (!urlInput.trim()) return

    try {
      setUploading(true)
      const result = await imagesAPI.addUrl(urlInput, `Image from URL`)
      
      if (result.success) {
        addImage(result.data)
        useToastStore.getState().success('Image added from URL')
        setUrlInput('')
        setShowUrlInput(false)
      }
    } catch (error) {
      console.error('Failed to add image from URL:', error)
      useToastStore.getState().error('Failed to add image from URL. Please check the URL.')
    } finally {
      setUploading(false)
    }
  }

  const handleDelete = async (imageId) => {
    setImageToDelete(imageId)
    setShowDeleteDialog(true)
  }

  const confirmDelete = async () => {
    if (!imageToDelete) return

    try {
      await imagesAPI.delete(imageToDelete)
      deleteImage(imageToDelete)
      useToastStore.getState().success('Image deleted successfully')
    } catch (error) {
      console.error('Failed to delete image:', error)
      useToastStore.getState().error('Failed to delete image')
    } finally {
      setShowDeleteDialog(false)
      setImageToDelete(null)
    }
  }

  const handleRename = (image) => {
    setImageToRename(image)
    setNewImageName(image.originalName || image.filename || '')
    setShowRenameModal(true)
  }

  const submitRename = async (e) => {
    e.preventDefault()
    if (!imageToRename || !newImageName.trim()) return

    try {
      const result = await imagesAPI.update(imageToRename.id, {
        originalName: newImageName.trim()
      })
      
      if (result.success) {
        // Update the image in the store
        // the same picture of the Grimoire's can be in the library twice: one name
        const same = (img) => img.id === imageToRename.id || (img.grimoireId && img.grimoireId === imageToRename.grimoireId)
        setImages(images.map(img => (same(img) ? { ...img, originalName: result.data.originalName } : img)))

        useToastStore.getState().success('Image renamed successfully')
        setShowRenameModal(false)
        setImageToRename(null)
        setNewImageName('')
      }
    } catch (error) {
      console.error('Failed to rename image:', error)
      useToastStore.getState().error(error.error?.message || 'Failed to rename image')
    }
  }

  const closeAssign = () => {
    setShowAssignModal(false)
    setSelectedImage(null)
    setSlotNumber('')
    setQuickNumber('')
    setShowNow(true)
  }

  const handleAssignToSlot = async (image) => {
    setSelectedImage(image)
    setSlotNumber('')
    setQuickNumber('')
    setShowNow(true)
    setShowAssignModal(true)
  }

  // the chosen slot's quick images (what a quick number would replace)
  useEffect(() => {
    const n = Number(slotNumber)
    if (!showAssignModal || !Number.isInteger(n) || n < 1) { setSlotQuick([]); return }
    let gone = false
    const t = setTimeout(() => {
      slotsAPI.get(n).then((r) => { if (!gone) setSlotQuick(r.data?.quick || []) }).catch(() => { if (!gone) setSlotQuick([]) })
    }, 200)
    return () => { gone = true; clearTimeout(t) }
  }, [slotNumber, showAssignModal])

  const submitAssignToSlot = async (e) => {
    e.preventDefault()
    if (!slotNumber || !selectedImage) return
    const q = quickNumber ? Number(quickNumber) - 1 : -1
    const show = q < 0 || showNow

    try {
      const body = {}
      if (show) Object.assign(body, { imageId: selectedImage.id, imageUrl: selectedImage.url })
      if (q >= 0) {
        // the slot's quick images as they are now, with this one in place q
        const current = (await slotsAPI.get(slotNumber)).data?.quick || []
        body.quick = Array.from({ length: QUICK_SLOTS }, (_, i) => (i === q ? {
          url: selectedImage.url,
          imageId: selectedImage.id ?? null,
          thumbnailUrl: selectedImage.thumbnailUrl || null,
          name: selectedImage.originalName || selectedImage.filename || null,
        } : current[i] || null))
      }
      await slotsAPI.update(slotNumber, body)
      useToastStore.getState().success(q < 0
        ? `Image assigned to Slot ${slotNumber}`
        : `Image put into quick image ${q + 1} of Slot ${slotNumber}${show ? ' and shown' : ''}`)
      closeAssign()
    } catch (error) {
      console.error('Failed to assign image:', error)
      useToastStore.getState().error('Failed to assign image to slot')
    }
  }

  // Newest first, so fresh uploads show up at the top
  const sortedImages = useMemo(
    () => [...images].sort((a, b) =>
      (b.createdAt || '').localeCompare(a.createdAt || '') || (b.id || 0) - (a.id || 0)
    ),
    [images]
  )

  const filteredImages = sortedImages.filter(img =>
    img.filename?.toLowerCase().includes(searchQuery.toLowerCase()) ||
    img.originalName?.toLowerCase().includes(searchQuery.toLowerCase())
  )

  const activeUploads = pendingUploads.filter(p => !p.failed).length

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <Header />
      
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        <div className="mb-6">
          <div className="flex items-baseline justify-between gap-4 mb-4">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Image Library</h1>
            <p className="hidden sm:block text-sm text-gray-500 dark:text-gray-400">
              Tip: drag &amp; drop images anywhere on this page to upload
            </p>
          </div>
          
          <div className="flex flex-col sm:flex-row gap-4">
            {/* Search */}
            <div className="flex-1 relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400 dark:text-gray-500" />
              <input
                type="text"
                placeholder="Search images..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
            </div>

            {/* Add URL Button */}
            <button
              onClick={() => setShowUrlInput(!showUrlInput)}
              disabled={uploading}
              className="flex items-center justify-center space-x-2 px-6 py-2 bg-gray-600 text-white rounded-lg font-medium hover:bg-gray-700 disabled:opacity-50"
              title="Add image by URL"
            >
              <LinkIcon className="w-5 h-5" />
              <span>Add URL</span>
            </button>

            {/* Paste Button */}
            {clipboardSupported && (
              <button
                onClick={handlePasteFromClipboard}
                disabled={uploading}
                className="flex items-center justify-center space-x-2 px-6 py-2 bg-green-600 text-white rounded-lg font-medium hover:bg-green-700 disabled:opacity-50"
                title="Paste image from clipboard"
              >
                <Clipboard className="w-5 h-5" />
                <span>Paste</span>
              </button>
            )}

            {/* Upload Button */}
            <button
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center justify-center space-x-2 px-6 py-2 bg-primary-600 text-white rounded-lg font-medium hover:bg-primary-700 disabled:opacity-50"
            >
              <Upload className="w-5 h-5" />
              <span>{activeUploads > 0 ? `Uploading ${activeUploads}...` : 'Upload Images'}</span>
            </button>
            
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/jpg,image/gif,image/webp"
              multiple
              onChange={handleUpload}
              className="hidden"
            />
          </div>

          {/* URL Input Form */}
          {showUrlInput && (
            <form onSubmit={handleUrlSubmit} className="mt-4 flex gap-2">
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://example.com/image.jpg"
                className="flex-1 px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500"
                autoFocus
                disabled={uploading}
              />
              <button
                type="submit"
                disabled={uploading || !urlInput.trim()}
                className="px-6 py-2 bg-primary-600 text-white rounded-lg font-medium hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Add
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowUrlInput(false)
                  setUrlInput('')
                }}
                className="px-6 py-2 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg font-medium hover:bg-gray-200 dark:hover:bg-gray-600"
              >
                Cancel
              </button>
            </form>
          )}

          {/* Paste Area */}
          {showPasteArea && (
            <div className="relative mt-4">
              <div
                ref={pasteAreaRef}
                contentEditable
                tabIndex={0}
                className="w-full px-4 py-8 border-2 border-dashed border-blue-400 bg-blue-50 dark:bg-blue-900/30 rounded-lg text-center text-blue-600 dark:text-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 cursor-text"
              >
                <Clipboard className="w-8 h-8 mx-auto mb-2" />
                <p className="font-medium">Click here and press Ctrl+V (⌘+V on Mac)</p>
                <p className="text-sm mt-1">Paste your image from clipboard to add to library</p>
              </div>
              <button
                onClick={() => setShowPasteArea(false)}
                className="absolute top-2 right-2 p-1 bg-white dark:bg-gray-800 rounded-full shadow-sm hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <X className="w-4 h-4 text-gray-600 dark:text-gray-400" />
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <div className="flex items-center justify-center h-64">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary-600"></div>
          </div>
        ) : filteredImages.length === 0 && pendingUploads.length === 0 ? (
          <div className="text-center py-12">
            <p className="text-gray-500 dark:text-gray-400 mb-4">
              {searchQuery ? 'No images found' : 'No images yet. Upload your first image!'}
            </p>
            {!searchQuery && (
              <button
                onClick={() => fileInputRef.current?.click()}
                className="px-6 py-3 bg-primary-600 text-white rounded-lg font-medium hover:bg-primary-700"
              >
                Upload Images
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
            {/* Uploads in progress (local preview until the server responds) */}
            {pendingUploads.map((item) => (
              <div
                key={item.key}
                className={`relative bg-white dark:bg-gray-800 rounded-lg border overflow-hidden ${
                  item.failed ? 'border-red-400' : 'border-primary-300 dark:border-primary-700'
                }`}
              >
                <div className="aspect-square bg-gray-100 dark:bg-gray-700 overflow-hidden relative">
                  <img
                    src={item.preview}
                    alt={item.name}
                    className={`w-full h-full object-cover ${item.failed ? 'opacity-40' : 'opacity-60'}`}
                  />
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
                    {item.failed ? (
                      <>
                        <AlertCircle className="w-8 h-8 text-red-600 dark:text-red-400" />
                        <div className="flex gap-2">
                          <button
                            onClick={() => retryUpload(item)}
                            className="flex items-center gap-1 px-2 py-1 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-200 text-xs font-medium rounded shadow hover:bg-gray-100 dark:hover:bg-gray-700"
                            title="Retry upload"
                          >
                            <RotateCw className="w-3 h-3" /> Retry
                          </button>
                          <button
                            onClick={() => removePending(item.key)}
                            className="p-1 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-400 rounded shadow hover:bg-gray-100 dark:hover:bg-gray-700"
                            title="Dismiss"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary-600"></div>
                    )}
                  </div>
                </div>
                <div className="p-2">
                  <p className="text-xs text-gray-700 dark:text-gray-300 truncate" title={item.name}>{item.name}</p>
                  <p className={`text-xs mt-1 ${item.failed ? 'text-red-600 dark:text-red-400' : 'text-primary-600 dark:text-primary-400'}`}>
                    {item.failed ? 'Upload failed' : 'Uploading...'}
                  </p>
                </div>
              </div>
            ))}

            {filteredImages.map((image) => (
              <div
                key={image.id}
                {...bindPreview(image)}
                className="group relative bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden hover:shadow-lg transition-shadow"
              >
                {/* Image */}
                <div className="aspect-square bg-gray-100 dark:bg-gray-700 overflow-hidden">
                  <img
                    src={image.thumbnailUrl || image.url}
                    alt={image.originalName}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover object-top cursor-pointer"
                    onClick={() => handleAssignToSlot(image)}
                  />
                </div>

                {/* Info */}
                <div className="p-2">
                  <p className="text-xs text-gray-700 dark:text-gray-300 truncate" title={image.originalName}>
                    {image.originalName || image.filename}
                  </p>
                  <div className="flex items-center justify-between mt-1">
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {image.width && image.height ? `${image.width} × ${image.height}` : ''}
                    </p>
                    {image.mimeType === 'image/webp' && (
                      <span className="text-[10px] px-1.5 py-0.5 bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300 rounded font-medium">
                        WebP
                      </span>
                    )}
                  </div>
                  {image.size && (
                    <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                      {formatFileSize(image.size)}
                      {getSavingsInfo(image) && (
                        <span className="text-green-600 dark:text-green-400 ml-1">
                          (↓{getSavingsInfo(image).percentage}%)
                        </span>
                      )}
                    </p>
                  )}
                </div>

                {/* Action Buttons (on hover) */}
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleRename(image)
                  }}
                  className="absolute top-2 left-2 p-2 bg-blue-600 text-white rounded-lg opacity-0 group-hover:opacity-100 transition-opacity z-10"
                  title="Rename image"
                >
                  <Edit2 className="w-4 h-4" />
                </button>

                {/* Delete Button (on hover) */}
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleDelete(image.id)
                  }}
                  className="absolute top-2 right-2 p-2 bg-red-600 text-white rounded-lg opacity-0 group-hover:opacity-100 transition-opacity z-10"
                  title="Delete image"
                >
                  <Trash2 className="w-4 h-4" />
                </button>

                {/* Click to assign overlay */}
                <div className="absolute inset-0 bg-black bg-opacity-0 group-hover:bg-opacity-40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                     onClick={() => handleAssignToSlot(image)}>
                  <p className="text-white font-medium text-sm">
                    Click to assign
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      <ImageHoverPreview preview={preview} />

      {/* Drag & drop overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-40 pointer-events-none flex items-center justify-center bg-primary-600 bg-opacity-10 border-4 border-dashed border-primary-500">
          <div className="flex flex-col items-center gap-2 px-8 py-6 bg-white dark:bg-gray-800 rounded-xl shadow-lg">
            <Upload className="w-10 h-10 text-primary-600 dark:text-primary-400" />
            <p className="text-lg font-semibold text-gray-900 dark:text-gray-100">Drop images to upload</p>
            <p className="text-sm text-gray-500 dark:text-gray-400">PNG, JPG, GIF or WebP up to 10 MB</p>
          </div>
        </div>
      )}

      {/* Assign to Slot Modal */}
      <Modal
        isOpen={showAssignModal}
        onClose={closeAssign}
        title="Assign to Slot"
      >
        <form onSubmit={submitAssignToSlot} className="space-y-4">
          <div>
            <label htmlFor="slotNumber" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Slot Number
            </label>
            <input
              id="slotNumber"
              type="number"
              min="1"
              value={slotNumber}
              onChange={(e) => setSlotNumber(e.target.value)}
              placeholder="Enter slot number (e.g., 1, 2, 3...)"
              className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500"
              autoFocus
              required
            />
          </div>

          <div>
            <label htmlFor="quickNumber" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Quick image <span className="font-normal text-gray-500 dark:text-gray-400">(optional)</span>
            </label>
            <select
              id="quickNumber"
              value={quickNumber}
              onChange={(e) => setQuickNumber(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500"
            >
              <option value="">None — only show it in the slot</option>
              {Array.from({ length: QUICK_SLOTS }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}{slotQuick[i] ? ` — replaces ${slotQuick[i].name || 'an image'}` : ' — empty'}
                </option>
              ))}
            </select>
            {quickNumber && (
              <label className="mt-2 flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                <input type="checkbox" checked={showNow} onChange={(e) => setShowNow(e.target.checked)} className="rounded" />
                Also show it in the slot now
              </label>
            )}
          </div>

          {selectedImage && (
            <div className="bg-gray-50 dark:bg-gray-900 p-3 rounded-lg">
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">Image to assign:</p>
              <div className="flex items-center space-x-3">
                <img
                  src={selectedImage.url}
                  alt={selectedImage.originalName}
                  className="w-16 h-16 object-cover rounded"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                      {selectedImage.originalName || selectedImage.filename}
                    </p>
                    {selectedImage.mimeType === 'image/webp' && (
                      <span className="text-[10px] px-1.5 py-0.5 bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300 rounded font-medium flex-shrink-0">
                        WebP
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {selectedImage.width} × {selectedImage.height}
                    {selectedImage.size && ` • ${formatFileSize(selectedImage.size)}`}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-end space-x-3">
            <button
              type="button"
              onClick={closeAssign}
              className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg font-medium transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!slotNumber}
              className="px-4 py-2 bg-primary-600 text-white rounded-lg font-medium hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {quickNumber ? (showNow ? 'Put in and show' : 'Put in quick image') : 'Assign to Slot'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Rename Image Modal */}
      <Modal
        isOpen={showRenameModal}
        onClose={() => {
          setShowRenameModal(false)
          setImageToRename(null)
          setNewImageName('')
        }}
        title="Rename Image"
      >
        <form onSubmit={submitRename} className="space-y-4">
          <div>
            <label htmlFor="imageName" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Image Name
            </label>
            <input
              id="imageName"
              type="text"
              value={newImageName}
              onChange={(e) => setNewImageName(e.target.value)}
              placeholder="Enter new image name"
              className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500"
              autoFocus
              required
            />
          </div>

          {imageToRename && (
            <div className="bg-gray-50 dark:bg-gray-900 p-3 rounded-lg">
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">Preview:</p>
              <div className="flex items-center space-x-3">
                <img
                  src={imageToRename.url}
                  alt={imageToRename.originalName}
                  className="w-16 h-16 object-cover rounded"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Current name:</p>
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                      {imageToRename.originalName || imageToRename.filename}
                    </p>
                    {imageToRename.mimeType === 'image/webp' && (
                      <span className="text-[10px] px-1.5 py-0.5 bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300 rounded font-medium flex-shrink-0">
                        WebP
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    {imageToRename.width} × {imageToRename.height}
                    {imageToRename.size && ` • ${formatFileSize(imageToRename.size)}`}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-end space-x-3">
            <button
              type="button"
              onClick={() => {
                setShowRenameModal(false)
                setImageToRename(null)
                setNewImageName('')
              }}
              className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg font-medium transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!newImageName.trim()}
              className="px-4 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              Rename
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        isOpen={showDeleteDialog}
        onClose={() => {
          setShowDeleteDialog(false)
          setImageToDelete(null)
        }}
        onConfirm={confirmDelete}
        title="Delete Image"
        message="Are you sure you want to delete this image? This action cannot be undone."
        confirmText="Delete"
        variant="danger"
      />
    </div>
  )
}

export default Library
