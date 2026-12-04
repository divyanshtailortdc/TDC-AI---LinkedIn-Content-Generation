'use client'

import { markDataChanged } from '@/components/refresh-on-back'
import { showToast } from '@/components/toast-notification'
import { choosePictureFile, preparePicture } from '@/lib/blogs/picture-file'
import type { Editor } from '@tiptap/react'
import { useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { BlogEditorBlog } from '../blogs-data'
import { addUploadedPicture, uploadFeaturedImage, uploadSectionImage } from '../picture-actions'

/**
 * The author's own pictures on the blog page: uploading one as the featured
 * image, in place of a section picture, or into the text at the cursor.
 * Replacing saves unsaved changes first (the server writes a new version);
 * adding one only puts it in the editor's text, saved with the next save.
 */
export function usePictureUploads({
  blog,
  savedFirst,
  applyServer,
  setSaved,
  editorRef
}: {
  blog: BlogEditorBlog
  /** Saves unsaved changes; false when that failed. */
  savedFirst: () => Promise<boolean>
  /** A server copy of the blog replaces the saved state and the draft. */
  applyServer: (blog: BlogEditorBlog) => void
  setSaved: Dispatch<SetStateAction<BlogEditorBlog>>
  editorRef: RefObject<Editor | null>
}) {
  const [uploadingImage, setUploadingImage] = useState(false)
  const [replacing, setReplacing] = useState<string | null>(null)
  const [addingPicture, setAddingPicture] = useState(false)
  // A second click while the first upload is still on its way does nothing.
  const working = useRef(false)

  /** The file checked and shrunk into a form, or null after saying why not. */
  const formOf = async (file: File, fields: Record<string, string> = {}) => {
    const prepared = await preparePicture(file)
    if ('error' in prepared) {
      showToast({ type: 'error', title: 'Not uploaded', message: prepared.error })
      return null
    }
    const form = new FormData()
    form.set('image', prepared.file)
    for (const [name, value] of Object.entries(fields)) form.set(name, value)
    return form
  }

  const once = async (task: () => Promise<void>) => {
    if (working.current) return
    working.current = true
    try {
      await task()
    } finally {
      working.current = false
    }
  }

  const uploadFeatured = (file: File) =>
    once(async () => {
      if (!(await savedFirst())) return
      setUploadingImage(true)
      try {
        const form = await formOf(file)
        if (!form) return
        const result = await uploadFeaturedImage(blog.id, form)
        if (!result.success) {
          showToast({ type: 'error', title: 'Not uploaded', message: result.error })
          return
        }
        markDataChanged()
        applyServer(result.blog)
        showToast({
          type: 'success',
          title: 'Your picture is the featured image',
          message: result.described
            ? 'Check its alt text and caption. The one it replaced is under Versions.'
            : 'Add its alt text below the picture. The one it replaced is under Versions.'
        })
      } finally {
        setUploadingImage(false)
      }
    })

  const replacePicture = (imageId: string, file: File) =>
    once(async () => {
      if (!(await savedFirst())) return
      setReplacing(imageId)
      try {
        const form = await formOf(file, { imageId })
        if (!form) return
        const result = await uploadSectionImage(blog.id, form)
        if (!result.success) {
          showToast({ type: 'error', title: 'Not replaced', message: result.error })
          return
        }
        markDataChanged()
        applyServer(result.blog)
        showToast({
          type: 'success',
          title: 'Picture replaced',
          message: result.described
            ? 'Check its alt text and caption (Edit on the picture). The one it replaced is under Versions.'
            : 'Add its alt text with Edit on the picture. The one it replaced is under Versions.'
        })
      } finally {
        setReplacing(null)
      }
    })

  /** Chooses a picture, uploads it and puts it in after the block the cursor is in. */
  const addPicture = () =>
    once(async () => {
      const file = await choosePictureFile()
      if (!file) return
      setAddingPicture(true)
      try {
        const form = await formOf(file, { section: headingAtCursor(editorRef.current) })
        if (!form) return
        const result = await addUploadedPicture(blog.id, form)
        if (!result.success) {
          showToast({ type: 'error', title: 'Not added', message: result.error })
          return
        }
        const { picture } = result
        // The editor can show it at once; the saved text gets it with the next save.
        setSaved(current => ({
          ...current,
          images: { ...current.images, [picture.id]: { ...picture.view, origin: 'upload' } }
        }))
        const editor = editorRef.current
        if (!editor || !insertPicture(editor, picture)) {
          showToast({ type: 'error', title: 'Not added', message: 'Reload the page and try again.' })
          return
        }
        showToast({
          type: 'success',
          title: 'Picture added',
          message: picture.alt
            ? 'Check its alt text and caption (Edit on the picture), then save.'
            : 'Add its alt text with Edit on the picture, then save.'
        })
      } finally {
        setAddingPicture(false)
      }
    })

  return {
    uploadingImage,
    replacing,
    addingPicture,
    /** An upload is changing the saved blog: the editor waits for it. */
    busy: uploadingImage || replacing !== null,
    uploadFeatured,
    replacePicture,
    addPicture
  }
}

/** The heading the cursor is under (the nearest one above it), or empty. */
function headingAtCursor(editor: Editor | null): string {
  if (!editor) return ''
  const at = editor.state.selection.from
  let heading = ''
  editor.state.doc.forEach((node, offset) => {
    if (offset < at && node.type.name === 'heading') heading = node.textContent
  })
  return heading.slice(0, 200)
}

/**
 * Puts the picture in after the top-level block the cursor is in (in place
 * of an empty paragraph), and selects it. False when the editor refused.
 */
function insertPicture(
  editor: Editor,
  picture: { id: string; alt: string; caption: string }
): boolean {
  const { state } = editor
  const $to = state.doc.resolve(state.selection.to)
  const node = { type: 'image', attrs: { imageId: picture.id, alt: picture.alt, caption: picture.caption } }
  if ($to.depth === 0) {
    return editor.chain().focus().insertContentAt(state.selection.to, node).run()
  }
  const block = $to.node(1)
  const range =
    block.type.name === 'paragraph' && block.content.size === 0
      ? { from: $to.before(1), to: $to.after(1) }
      : $to.after(1)
  return editor.chain().focus().insertContentAt(range, node).run()
}
