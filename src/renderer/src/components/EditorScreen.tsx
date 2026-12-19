import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Copy,
  ClipboardPaste,
  Undo2,
  Redo2,
  RotateCcw,
  Loader2,
  Crop,
  RotateCcwSquare,
  RotateCwSquare,
  SquareSplitHorizontal,
  ArrowLeft,
  PanelRight,
  Upload,
  X,
  TriangleAlert
} from 'lucide-react'
import {
  capabilitiesOf,
  hasWhiteBalance,
  negativePrint,
  supportedRecipe,
  type EditRecipe,
  type PreviewRegion
} from '@shared/editor'
import {
  useEditorStore,
  isTextEditing,
  needsX3iMerge,
  previewCurrent,
  geometryKey,
  asShotRecipe
} from '../stores/editorStore'
import { useQueueStore } from '../stores/queueStore'
import { useSettingsStore } from '../stores/settingsStore'
import { t } from '../lib/strings'
import { Button } from './ui/button'
import { ScopeSourceControls, type ScopeSource } from './ScopeSourceControls'
import { AS_SHOT, areaFor, useScopeSourceStore } from '../stores/scopeSourceStore'
import { ResizablePanel } from './ui/resizablePanel'
import { useToolbarSwap } from '../hooks/useToolbarSwap'
import { useDelayedLoading } from '../hooks/useDelayedLoading'
import { ZoomControls } from './ZoomControls'
import { ZoomablePreview } from './ZoomablePreview'
import { useCurveQualifier } from '../stores/curveQualifierStore'
import { useScopeImage } from '../hooks/useScopeImage'
import { FileFilmstrip } from './FileFilmstrip'
import { ColorScope } from './ColorScope'
import { ScopeMenu } from './ScopeMenu'
import { BatchProgress } from './BatchProgress'
import { EditorControls, EmulsionControls } from './EditorControls'
import { LookPicker } from './LookPicker'
import { PhotoInfo } from './PhotoInfo'
import { CropAutoButtons, CropControls } from './CropControls'
import { CropPreview } from './CropPreview'
import { FULL, matchAspect } from '../lib/cropGeometry'
import { DevelopingPreview } from './DevelopingPreview'
import { DevelopingCloud } from '../lib/developingCloud'
import { CullError, ExportButton, FilterButton } from './Toolbar'
import { EXPORT_SCREEN, useExportMenu } from '../hooks/useExportMenu'
import { useToolbarOverflow } from '../hooks/useToolbarOverflow'
import { OverflowMenu, type OverflowAction } from './ui/overflowMenu'
import { FilterBar } from './FilterBar'
import { cn } from '../lib/cn'
import { withShortcut } from '../lib/shortcut'
import type { MenuCommand } from '@shared/ipc'
import { invalidateNativeMenu } from '../lib/nativeMenu'
import { cullActions, keyOf, labelOf, showActions, type MenuAction } from '../lib/menuActions'
import { registerCommands, runCommand } from '../lib/commands'

type SidebarPage = 'edit' | 'emulsion' | 'paper'

// Collapse order of the edit toolbar into the overflow menu, least important first.
const OVERFLOW_ORDER = [
  'copy',
  'paste',
  'reset',
  'compare',
  'redo',
  'undo',
  'crop',
  'panel',
  'done',
  'export'
]

export function EditorScreen(): React.JSX.Element {
  const editor = useEditorStore()
  const files = useQueueStore((state) => state.files)
  const activeId = useQueueStore((state) => state.activeId)
  const busy = useQueueStore((state) => state.isProcessing || state.isPreparing)
  const scope = useSettingsStore((state) => state.settings.inspectorScopeMode)
  const panelOpen = useSettingsStore((state) => state.settings.editorPanelOpen)
  const filterOpen = useQueueStore((state) => state.filterOpen)
  const [picking, setPicking] = useState(false)
  const [mixPicking, setMixPickingState] = useState<0 | 1 | 2 | null>(null)
  const setMixPicking = useCallback((output: 0 | 1 | 2 | null) => {
    setMixPickingState(output)
    if (output !== null) {
      setPicking(false)
      setQualifying(false)
    }
  }, [])
  // W arms the picker only while its controls are enabled. It can always turn it off.
  const canPick = useRef(false)
  const scopeSource = useScopeSourceStore((s) => s.source)
  // While armed, a click or a drag on the photo sets the area that the Qualifier measures.
  const [qualifying, setQualifying] = useState(false)
  const qualified = useScopeSourceStore((s) => s.qualified)
  // The white balance picker and the Qualifier use the same clicks, so one disarms the other.
  if (picking && qualifying) setQualifying(false)
  if (picking && mixPicking !== null) setMixPickingState(null)
  // The tone curve Qualifier uses the same clicks. The last armed tool wins.
  const curvePicking = useCurveQualifier((s) => s.armed)
  useEffect(() => {
    if (picking || mixPicking !== null || qualifying) useCurveQualifier.getState().arm(false)
  }, [picking, mixPicking, qualifying])
  useEffect(() => {
    if (!curvePicking) return
    setPicking(false)
    setMixPickingState(null)
    setQualifying(false)
  }, [curvePicking])
  // Turning the Qualifier on arms it. Turning it off clears its area.
  const chooseScope = (next: ScopeSource): void => {
    if (next === 'qualifier') {
      setPicking(false)
      setMixPickingState(null)
    }
    setQualifying(next === 'qualifier')
    useScopeSourceStore.getState().choose(next, false)
  }
  const [sidebarPage, setSidebarPage] = useState<SidebarPage>('edit')
  const sidebarBody = useRef<HTMLDivElement>(null)
  const sidebarBack = useRef<HTMLButtonElement>(null)
  const previousSidebar = useRef<SidebarPage>('edit')
  const sidebarScroll = useRef<Record<SidebarPage, number>>({ edit: 0, emulsion: 0, paper: 0 })
  const navigateSidebar = useCallback(
    (page: SidebarPage): void => {
      setPicking(false)
      setMixPickingState(null)
      setQualifying(false)
      sidebarScroll.current[sidebarPage] = sidebarBody.current?.scrollTop ?? 0
      setSidebarPage(page)
    },
    [sidebarPage]
  )
  useLayoutEffect(() => {
    const body = sidebarBody.current
    const previous = previousSidebar.current
    previousSidebar.current = sidebarPage
    if (!body || previous === sidebarPage) return
    const returning = sidebarPage === 'edit' || previous === 'paper'
    body.scrollTop = returning ? sidebarScroll.current[sidebarPage] : 0
    if (returning) {
      const origin = body.querySelector<HTMLElement>(`[data-sidebar-page="${previous}"]`)
      const fallback = body.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      const focus = origin ?? fallback ?? sidebarBack.current
      focus?.focus({ preventScroll: true })
    } else sidebarBack.current?.focus()
    if (!body.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const animation = body.animate(
      [
        { opacity: 0, transform: `translateX(${returning ? -20 : 20}px)` },
        { opacity: 1, transform: 'translateX(0)' }
      ],
      { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
    )
    return () => animation.cancel()
  }, [sidebarPage])
  // The aspect option is fixed on entering crop mode so resizing keeps its shape.
  const [aspect, setAspect] = useState('free')
  // A short notice over the crop preview, such as an Upright failure.
  const [cropNotice, setCropNotice] = useState<{ text: string } | null>(null)
  useEffect(() => {
    if (!cropNotice) return
    const timer = setTimeout(() => setCropNotice(null), 3000)
    return () => clearTimeout(timer)
  }, [cropNotice])
  const active = files.find((file) => file.id === activeId)
  const file = files.find((file) => file.path === editor.session?.path)
  const currentFile = active ?? file
  const doc = editor.session ? editor.documents[editor.session.path] : undefined
  // A qualified area belongs to one photo and its framing. It shows only while both match,
  // so it comes back after the library, a reopen, or an undone crop. The as-shot framing
  // matches the embedded JPEG that the library shows.
  const geometry = doc && geometryKey(doc.recipe)
  const framing = useMemo(
    () =>
      !geometry
        ? []
        : geometry === geometryKey(asShotRecipe(editor.session, { seed: 0 }))
          ? [geometry, AS_SHOT]
          : [geometry],
    [geometry, editor.session]
  )
  const frameKey = `${editor.session?.sessionId}:${geometry}`
  // The photo and the geometry of the frame on screen. A new preview shows only after it
  // decodes, so until then the previous frame, of other geometry, can stay on screen.
  const [shownArea, setShownArea] = useState<string | null>(null)
  const qualify = (region: PreviewRegion): void => {
    // A frame of other geometry, as before an undone rotation paints, shows other pixels.
    // The latest render must match too: a point gets its square from that render's size,
    // which can differ after an undo and a redo before either frame paints.
    if (shownArea !== frameKey || editor.previewGeometry !== geometry) return
    if (editor.session)
      useScopeSourceStore.getState().qualify({ path: editor.session.path, framing, region })
    setQualifying(false)
  }
  // An X3I whose SFD RAW is not stored yet merges it, and only its SFD RAW section works.
  const x3iPending = needsX3iMerge(editor)
  useEffect(() => {
    if (!doc?.recipe.film && sidebarPage === 'paper') navigateSidebar('edit')
  }, [doc?.recipe.film, sidebarPage, navigateSidebar])
  // The photo's geometry when crop mode opened; Cancel puts it back.
  const entry = useRef<{ path: string; geometry: Partial<EditRecipe> }>()
  const enterCrop = (): void => {
    setPicking(false)
    setMixPickingState(null)
    setQualifying(false)
    editor.compare(false)
    const width = editor.preview?.sourceWidth
    const height = editor.preview?.sourceHeight
    if (doc && width && height)
      setAspect(
        matchAspect(
          doc.recipe.crop ?? FULL,
          editor.session?.asShotCrop ?? FULL,
          doc.recipe.rotation,
          width,
          height
        )
      )
    if (editor.session && doc) {
      const { crop, rotation, straighten, pitch, yaw } = doc.recipe
      entry.current = {
        path: editor.session.path,
        geometry: { crop, rotation, straighten, pitch, yaw }
      }
    }
    editor.setCropping(true)
  }
  const { change, setCropping } = editor
  // Leaving the editor screen (Export, the library) applies the crop, so crop
  // mode never outlives the Cancel snapshot kept here.
  useEffect(
    () => () => {
      const state = useEditorStore.getState()
      if (state.cropping) state.setCropping(false)
    },
    []
  )
  const cancelCrop = useCallback((): void => {
    const saved = entry.current
    // Only restore onto the photo the snapshot came from, and only if it changed.
    if (saved && doc && saved.path === editor.session?.path) {
      const changed = (Object.keys(saved.geometry) as Array<keyof EditRecipe>).some(
        (key) => JSON.stringify(saved.geometry[key]) !== JSON.stringify(doc.recipe[key])
      )
      if (changed) change(saved.geometry)
    }
    entry.current = undefined
    setCropping(false)
  }, [doc, editor.session?.path, change, setCropping])

  const requestedPath = useRef<string>()
  useEffect(() => {
    if (
      active &&
      !active.pending &&
      !busy &&
      !editor.loading &&
      requestedPath.current !== active.path &&
      active.path !== editor.session?.path
    ) {
      requestedPath.current = active.path
      void editor.open(active)
    }
  }, [active, busy, editor])
  useEffect(() => {
    setPicking(false)
    setMixPickingState(null)
    setQualifying(false)
    previousSidebar.current = 'edit'
    sidebarScroll.current = { edit: 0, emulsion: 0, paper: 0 }
    if (sidebarBody.current) sidebarBody.current.scrollTop = 0
    setSidebarPage('edit')
  }, [editor.session?.sessionId])
  useEffect(() => {
    if (editor.cropping || x3iPending) navigateSidebar('edit')
    // The SFD RAW section shows near the top of the panel.
    if (x3iPending) {
      sidebarScroll.current.edit = 0
      if (sidebarBody.current) sidebarBody.current.scrollTop = 0
    }
  }, [editor.cropping, x3iPending, navigateSidebar])
  useEffect(() => {
    if (sidebarPage === 'edit') return
    const back = (event: KeyboardEvent): void => {
      // An open dialog, such as the shortcut sheet, closes first.
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"][data-state="open"]'))
        return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) navigateSidebar('edit')
    }
    window.addEventListener('keydown', back, true)
    return () => window.removeEventListener('keydown', back, true)
  }, [sidebarPage, navigateSidebar])
  useEffect(() => {
    // The other keys of the editor are in `shortcuts.json` (see the commands below).
    const keydown = (event: KeyboardEvent): void => {
      if (isTextEditing(event.target) || event.defaultPrevented || event.key !== 'Escape') return
      event.preventDefault()
      // Holding Escape must not cancel crop mode and then close the editor.
      if (event.repeat) return
      if (mixPicking !== null) setMixPickingState(null)
      else if (picking) setPicking(false)
      else if (curvePicking) useCurveQualifier.getState().arm(false)
      else if (qualifying) setQualifying(false)
      else if (editor.cropping) cancelCrop()
      else if (!busy) void editor.close()
    }
    document.addEventListener('keydown', keydown)
    return () => document.removeEventListener('keydown', keydown)
  }, [editor, busy, picking, mixPicking, curvePicking, qualifying, cancelCrop])
  const displayFile = useMemo(
    () =>
      file &&
      file.path === currentFile?.path &&
      editor.preview?.sessionId === editor.session?.sessionId &&
      editor.preview
        ? {
            ...file,
            displayPreviewUrl: editor.preview.url,
            orientation: 1,
            aspectRatio: undefined
          }
        : undefined,
    [file, currentFile?.path, editor.preview, editor.session?.sessionId]
  )
  // An X3I that waits for its merge has no render. Its embedded preview can still zoom and pan.
  const previewFile =
    displayFile ?? (x3iPending && file?.path === currentFile?.path ? file : undefined)
  const placeholderDoc = currentFile && editor.documents[currentFile.path]
  const savedSourceMatches =
    !placeholderDoc?.sourceRevision ||
    !currentFile?.edit?.sourceRevision ||
    currentFile.edit.sourceRevision === placeholderDoc.sourceRevision
  // The photo's saved previews show its current edit.
  const savedMatches =
    !!currentFile &&
    (!currentFile.edit || !!currentFile.edit.previewUrl) &&
    (!placeholderDoc ||
      (!placeholderDoc.dirty &&
        !placeholderDoc.gesture &&
        (currentFile.edit
          ? currentFile.edit.revision === placeholderDoc.revision &&
            currentFile.edit.sourceRevision === placeholderDoc.sourceRevision &&
            JSON.stringify(
              supportedRecipe(currentFile.edit.recipe, capabilitiesOf(currentFile))
            ) === JSON.stringify(placeholderDoc.recipe)
          : placeholderDoc.storage === 'none')))
  const loadingFile = !previewFile && currentFile && !currentFile.pending ? currentFile : undefined
  // The placeholder stays over the first preview while its cloud condenses.
  const [condensing, setCondensing] = useState<typeof loadingFile>()
  const cloudFile =
    loadingFile ?? (displayFile && condensing?.path === displayFile.path ? condensing : undefined)
  if (cloudFile !== condensing) setCondensing(cloudFile)
  // It condenses once the preview paints, or after a second if that preview cannot paint.
  // Each cleared preview, such as a crop mode change, waits for a new paint.
  const [painted, setPainted] = useState(false)
  const previewShown = !!displayFile
  // A change between the SFD RAW and the unfused RAW of an X3I turns the preview
  // into particles until the photo renders again.
  const [morph, setMorph] = useState<string>()
  // While zoomed, the tile of the current view shows what is on screen.
  const viewTile =
    editor.viewport &&
    editor.tile &&
    JSON.stringify(editor.tile.viewport) === JSON.stringify(editor.viewport)
  const showLoading = useDelayedLoading(
    previewShown &&
      !doc?.gesture &&
      !editor.loading &&
      !editor.renderFailed &&
      (editor.rendering || !!(viewTile ? editor.tile : editor.preview)?.draft),
    editor.session?.sessionId,
    2000
  )
  if (editor.switching && !morph && displayFile)
    setMorph(viewTile ? editor.tile!.url : displayFile.displayPreviewUrl)
  if (morph && !displayFile) setMorph(undefined)
  if (!previewShown && painted) setPainted(false)
  useEffect(() => {
    if (!previewShown) return
    const timer = setTimeout(() => setPainted(true), 1000)
    return () => clearTimeout(timer)
  }, [previewShown])
  const unavailable = !doc || !displayFile || editor.loading || busy
  useEffect(() => {
    if (unavailable || editor.before || !doc?.recipe.rawColor || cloudFile || !panelOpen)
      setMixPickingState(null)
  }, [unavailable, editor.before, doc?.recipe.rawColor, cloudFile, panelOpen])
  // A monochrome DNG, or a DNG with the Mono demosaic, has no white balance to pick.
  const whiteBalance =
    !editor.session || !doc || hasWhiteBalance(capabilitiesOf(editor.session), doc.recipe)
  if (picking && !whiteBalance) setPicking(false)
  canPick.current = !unavailable && !editor.before && !cloudFile && whiteBalance
  // The curve Qualifier reads the edited preview, as the curve's histogram does.
  const curveImage = useScopeImage(curvePicking ? displayFile?.displayPreviewUrl : undefined)
  /** The mean color of 3 by 3 preview pixels at a point, 0 to 1. */
  const curveSample = (x: number, y: number): [number, number, number] | null => {
    if (!curveImage || curveImage === 'loading') return null
    const { width, height, data } = curveImage
    const cx = Math.round(x * (width - 1))
    const cy = Math.round(y * (height - 1))
    const sum: [number, number, number] = [0, 0, 0]
    let n = 0
    for (let j = Math.max(0, cy - 1); j <= Math.min(height - 1, cy + 1); j++)
      for (let i = Math.max(0, cx - 1); i <= Math.min(width - 1, cx + 1); i++, n++)
        for (let c = 0; c < 3; c++) sum[c] += data[(j * width + i) * 4 + c] / 255
    return sum.map((v) => v / n) as [number, number, number]
  }
  // The editor commands of the menu bar and the keys, as the toolbar buttons do. They
  // register again after each render, so that they read the current state.
  const rotate = (turns: number): boolean => {
    if (unavailable || !doc || editor.before) return false
    change({ rotation: (doc.recipe.rotation + turns) % 4 })
    return true
  }
  useEffect(() =>
    registerCommands({
      compare: () => {
        if (unavailable || editor.cropping) return false
        editor.compare(!editor.before)
        return true
      },
      negativePreview: () => {
        if (!doc || !negativePrint(doc.recipe.film)) return false
        useEditorStore.setState({ negativePreview: !editor.negativePreview })
        return true
      },
      // A second Crop applies the crop, as the Crop button of crop mode does.
      crop: () => {
        if (unavailable || (x3iPending && !editor.cropping)) return false
        if (editor.cropping) setCropping(false)
        else enterCrop()
        return true
      },
      whiteBalancePicker: () => {
        if (editor.cropping || !(picking || canPick.current)) return false
        setPicking(!picking)
        return true
      },
      rotateLeft: () => rotate(3),
      rotateRight: () => rotate(1),
      // Crop mode's Cancel could not undo a reset.
      resetEdits: () => {
        if (unavailable || editor.cropping || editor.before) return false
        editor.reset()
        return true
      }
    })
  )
  // The toolbar lags behind crop mode while its buttons animate out and in.
  const swap = useToolbarSwap(editor.cropping)
  const inert = swap.leaving ? { inert: '' } : {}
  // Narrow windows move edit buttons into a menu, least important first. Crop mode keeps its own.
  const hidden = useToolbarOverflow(swap.ref, swap.shown ? 0 : OVERFLOW_ORDER.length)
  const folded = new Set(OVERFLOW_ORDER.slice(0, hidden))
  const selectedIds = useQueueStore((state) => state.selectedIds)
  const exportIds = selectedIds.size || !file ? selectedIds : new Set([file.id])
  const exportMenu = useExportMenu(exportIds, 'editor')
  const naturalSize = useMemo(
    () =>
      editor.preview?.fullWidth && editor.preview.fullHeight
        ? { width: editor.preview.fullWidth, height: editor.preview.fullHeight }
        : undefined,
    [editor.preview?.fullWidth, editor.preview?.fullHeight]
  )
  // A negative print can show as a positive. Before shows the original, so it stays as it is.
  const inverted =
    editor.negativePreview && !editor.before && !!doc && negativePrint(doc.recipe.film)
  // While zoomed, an edit renders the tile first, and the whole-image preview later.
  // The scope reads the preview of the current recipe. Until it arrives, the scope keeps
  // its last paint as pending.
  const sourceUrl = !editor.viewport || previewCurrent(editor) ? editor.preview?.url : undefined
  // The preview gives points and rectangles as 0 to 1 of the image that it shows: the
  // rendered preview, cropped and oriented. The scope reads the same preview, so they
  // need no conversion. Crop mode renders the photo without its crop, so it measures all of it.
  const scopeRegion =
    scopeSource === 'qualifier' && !editor.cropping
      ? areaFor(qualified, editor.session?.path, framing)
      : null
  const qualifyPoint = (x: number, y: number): void => {
    // A point measures a square of about 2 percent of the long edge, in preview pixels.
    const { width = 1, height = 1 } = editor.preview ?? {}
    const side = Math.max(width, height) * 0.02
    const w = Math.min(1, side / width)
    const h = Math.min(1, side / height)
    qualify({
      x: Math.max(0, Math.min(1 - w, x - w / 2)),
      y: Math.max(0, Math.min(1 - h, y - h / 2)),
      width: w,
      height: h
    })
  }
  const scopeProps = {
    // The scope reads its pixels after the developing cloud leaves.
    // The read would make the cloud skip frames.
    url: displayFile && !cloudFile && sidebarPage === 'edit' ? sourceUrl : undefined,
    region: scopeRegion,
    fileId: currentFile?.id,
    pending: !!cloudFile || editor.loading || (!!editor.viewport && !sourceUrl),
    mode: scope
  }
  // A tiny scope shows in the header while the full one is scrolled away.
  // An X3I that merges its SFD RAW shows the panel for the merge progress.
  const sidebarShown = panelOpen || editor.cropping || x3iPending
  const scopeBox = useRef<HTMLDivElement>(null)
  const [scopeHidden, setScopeHidden] = useState(false)
  useEffect(() => {
    const target = scopeBox.current
    if (!target || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => setScopeHidden(!entry.isIntersecting), {
      root: sidebarBody.current
    })
    observer.observe(target)
    return () => {
      observer.disconnect()
      setScopeHidden(false)
    }
  }, [sidebarShown, editor.cropping])
  // The tiny scope goes away when the full one shows, so the focus moves to the scope area.
  const showScope = (): void => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    sidebarBody.current?.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' })
    document.getElementById('scope-qualifier')?.focus({ preventScroll: true })
  }
  // WebKit before Safari 27 ignores the scroll padding when it shows the keyboard focus.
  // Each section around the focus can have a stuck header of 40 px above it. A header
  // sticks below the headers of the sections around it, not below its own.
  // A focus from the pointer does not scroll, so a click or a drag does not jump.
  const pointerFocus = useRef(false)
  const revealFocus = (event: React.FocusEvent<HTMLDivElement>): void => {
    const pointer = pointerFocus.current
    pointerFocus.current = false
    const target = event.target
    let band = target.closest('summary') ? -40 : 0
    let section = target.closest('details')
    while (section) {
      band += 40
      section = section.parentElement!.closest('details')
    }
    if (pointer || band <= 0) return
    const body = event.currentTarget
    const hidden = body.getBoundingClientRect().top + band - target.getBoundingClientRect().top
    if (hidden > 0) body.scrollTop -= hidden
  }
  // The preview's context menu acts on the open photo. It closes when another photo opens.
  const previewMenuId = useId()
  useEffect(
    () => () => invalidateNativeMenu(previewMenuId),
    [previewMenuId, editor.session?.sessionId, editor.cropping]
  )
  const previewMenu = (point: { x: number; y: number } | null, x: number, y: number): void => {
    if (editor.cropping || editor.closing || !file) return
    const session = editor.session?.sessionId
    const command = (name: MenuCommand, item?: Partial<MenuAction>): MenuAction => ({
      value: name,
      label: labelOf(name),
      accelerator: keyOf(name),
      run: () => runCommand(name, { source: 'context' }),
      ...item
    })
    showActions(
      previewMenuId,
      x,
      y,
      [
        command('compare', { checked: editor.before, disabled: unavailable }),
        {
          value: 'zoom',
          label: t('context.zoom'),
          run: () => {},
          items: [
            command('zoomFit', { label: t('preview.fit') }),
            command('zoomActual', { label: '100%' })
          ]
        },
        {
          value: 'whiteBalance',
          label: t('context.pick_white_balance'),
          separatorBefore: true,
          disabled: !point || !canPick.current,
          run: () => {
            setPicking(false)
            setMixPickingState(null)
            if (point) void editor.pickWhiteBalance(point.x, point.y)
          }
        },
        command('crop', { disabled: unavailable || x3iPending }),
        command('rotateLeft', { disabled: unavailable }),
        command('rotateRight', { disabled: unavailable }),
        command('copyEdits', { separatorBefore: true, disabled: unavailable }),
        command('pasteEdits', { disabled: unavailable || !editor.clipboard }),
        command('resetEdits', { disabled: unavailable }),
        ...cullActions([file]),
        {
          value: 'export',
          label: t('context.convert'),
          separatorBefore: true,
          disabled: unavailable,
          run: () => {},
          items: [
            command('exportJpeg', { label: t('batch.export_jpeg') }),
            command('exportTiff', { label: t('batch.export_tiff') }),
            command('exportSelected')
          ]
        },
        command('showInFinder')
      ],
      () => {
        const now = useEditorStore.getState()
        return now.session?.sessionId !== session || now.cropping || now.closing
      }
    )
  }
  const history = (
    <>
      {!folded.has('undo') && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('editor.undo')}
          title={withShortcut(t('editor.undo'), 'undoEdit')}
          disabled={unavailable || !doc?.past.length}
          onClick={editor.undo}
        >
          <Undo2 className="h-4 w-4" />
        </Button>
      )}
      {!folded.has('redo') && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('editor.redo')}
          title={withShortcut(t('editor.redo'), 'redoEdit')}
          disabled={unavailable || !doc?.future.length}
          onClick={editor.redo}
        >
          <Redo2 className="h-4 w-4" />
        </Button>
      )}
    </>
  )
  // In toolbar order.
  const actions: OverflowAction[] = [
    {
      id: 'copy',
      label: t('editor.copy'),
      icon: Copy,
      disabled: unavailable,
      onSelect: () => editor.copy()
    },
    {
      id: 'paste',
      label: t('editor.paste'),
      icon: ClipboardPaste,
      disabled: unavailable || !editor.clipboard,
      onSelect: () => void editor.paste()
    },
    {
      id: 'reset',
      label: t('editor.reset'),
      icon: RotateCcw,
      disabled: unavailable,
      onSelect: editor.reset
    },
    {
      id: 'undo',
      label: t('editor.undo'),
      icon: Undo2,
      disabled: unavailable || !doc?.past.length,
      onSelect: editor.undo
    },
    {
      id: 'redo',
      label: t('editor.redo'),
      icon: Redo2,
      disabled: unavailable || !doc?.future.length,
      onSelect: editor.redo
    },
    {
      id: 'compare',
      label: t('editor.compare'),
      icon: SquareSplitHorizontal,
      disabled: unavailable,
      pressed: editor.before,
      onSelect: () => editor.compare(!editor.before)
    },
    {
      id: 'crop',
      label: t('editor.crop'),
      icon: Crop,
      disabled: unavailable || x3iPending,
      onSelect: enterCrop
    },
    {
      id: 'done',
      label: t('editor.done'),
      icon: ArrowLeft,
      disabled: busy,
      onSelect: () => void editor.close()
    },
    {
      id: 'export',
      label: t('button.convert'),
      icon: Upload,
      disabled: unavailable || !file,
      items: [{ value: EXPORT_SCREEN, label: t('toolbar.convert_selected') }, ...exportMenu.items],
      onSelect: (value) =>
        value === EXPORT_SCREEN ? exportMenu.openScreen() : exportMenu.select(value)
    },
    {
      id: 'panel',
      label: t('editor.togglePanel'),
      icon: PanelRight,
      pressed: panelOpen,
      onSelect: () => void useSettingsStore.getState().update({ editorPanelOpen: !panelOpen })
    }
  ]
  const shows = (...ids: string[]): boolean => ids.some((id) => !folded.has(id))
  // Copy folds first, so the overflow menu takes its place at the start of the toolbar.
  const copyGroup = folded.size > 0 || shows('copy', 'paste')
  const editGroup = shows('reset', 'undo', 'redo', 'compare', 'crop')
  const content = (
    <div className="flex h-full min-h-0 flex-col bg-tone-950">
      <div
        ref={swap.ref}
        data-tauri-drag-region
        className="window-toolbar flex h-12 shrink-0 items-center justify-between gap-2 border-b border-ink/10 px-3"
      >
        <div className="flex min-w-0 items-center gap-2">
          {!swap.shown && (
            <div data-swap className="contents" {...inert}>
              <FilterButton />
              <CullError />
              <div role="separator" aria-orientation="vertical" className="h-5 w-px bg-ink/15" />
              <ZoomControls />
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <BatchProgress />
          {/* Keyed so the two toolbars never share (and pass focus through) buttons. */}
          {swap.shown ? (
            <div key="crop" data-swap className="contents" {...inert}>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('editor.rotateLeft')}
                title={withShortcut(t('editor.rotateLeft'), 'rotateLeft')}
                disabled={unavailable || !doc}
                onClick={() => doc && change({ rotation: (doc.recipe.rotation + 3) % 4 })}
              >
                <RotateCcwSquare className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('editor.rotate')}
                title={withShortcut(t('editor.rotate'), 'rotateRight')}
                disabled={unavailable || !doc}
                onClick={() => doc && change({ rotation: (doc.recipe.rotation + 1) % 4 })}
              >
                <RotateCwSquare className="h-4 w-4" />
              </Button>
              {doc && (
                <CropAutoButtons recipe={doc.recipe} notify={(text) => setCropNotice({ text })} />
              )}
              <div
                role="separator"
                aria-orientation="vertical"
                className="mx-1 h-5 w-px bg-ink/15"
              />
              {history}
              <div
                role="separator"
                aria-orientation="vertical"
                className="mx-1 h-5 w-px bg-ink/15"
              />
              <Button variant="bordered" size="sm" disabled={unavailable} onClick={cancelCrop}>
                {t('button.cancel')}
              </Button>
              <Button
                variant="ghost"
                className="export-action"
                size="sm"
                disabled={unavailable}
                onClick={() => setCropping(false)}
              >
                {t('editor.crop')}
              </Button>
            </div>
          ) : (
            <div key="edit" data-swap className="contents" {...inert}>
              <OverflowMenu actions={actions.filter((action) => folded.has(action.id))} />
              {!folded.has('copy') && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('editor.copy')}
                  title={withShortcut(t('editor.copy'), 'copyEdits')}
                  disabled={unavailable}
                  onClick={() => editor.copy()}
                >
                  <Copy className="h-4 w-4" />
                </Button>
              )}
              {!folded.has('paste') && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('editor.paste')}
                  title={withShortcut(t('editor.paste'), 'pasteEdits')}
                  disabled={unavailable || !editor.clipboard}
                  onClick={() => void editor.paste()}
                >
                  <ClipboardPaste className="h-4 w-4" />
                </Button>
              )}
              {copyGroup && editGroup && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  className="mx-1 h-5 w-px bg-ink/15"
                />
              )}
              {/* Resets every adjustment; crop mode's Cancel could not undo it. */}
              {!folded.has('reset') && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('editor.reset')}
                  title={withShortcut(t('editor.reset'), 'resetEdits')}
                  disabled={unavailable}
                  onClick={editor.reset}
                >
                  <RotateCcw className="h-4 w-4" />
                </Button>
              )}
              {history}
              {!folded.has('compare') && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('editor.compare')}
                  title={withShortcut(t('editor.compare'), 'compare')}
                  aria-pressed={editor.before}
                  disabled={unavailable}
                  onClick={() => editor.compare(!editor.before)}
                >
                  <SquareSplitHorizontal className="h-4 w-4" />
                </Button>
              )}
              {!folded.has('crop') && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('editor.crop')}
                  title={withShortcut(t('editor.crop'), 'crop')}
                  disabled={unavailable || x3iPending}
                  onClick={enterCrop}
                >
                  <Crop className="h-4 w-4" aria-hidden="true" />
                </Button>
              )}
              {(copyGroup || editGroup) && shows('done', 'export', 'panel') && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  className="mx-1 h-5 w-px bg-ink/15"
                />
              )}
              {!folded.has('done') && (
                <Button
                  variant="ghost"
                  size="md"
                  disabled={busy}
                  onClick={() => void editor.close()}
                >
                  {t('editor.done')}
                </Button>
              )}
              {!folded.has('export') && (
                <ExportButton
                  disabled={unavailable || !file}
                  ids={exportIds}
                  returnScreen="editor"
                />
              )}
              {!folded.has('panel') && (
                <Button
                  variant="ghost"
                  size="icon"
                  title={withShortcut(t('editor.togglePanel'), 'togglePanel')}
                  aria-label={t('editor.togglePanel')}
                  aria-pressed={panelOpen}
                  // The same gap as in the browser toolbar.
                  className={cn('ml-1', panelOpen && 'bg-ink/15 text-tone-100')}
                  onClick={() =>
                    void useSettingsStore.getState().update({ editorPanelOpen: !panelOpen })
                  }
                >
                  <PanelRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      {editor.error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-danger/20 bg-danger/10 px-4 py-2 text-xs text-danger"
        >
          <span>{editor.error}</span>
          <Button
            size="sm"
            variant="bordered"
            onClick={() => {
              if (editor.session) {
                void editor.flush()
                editor.render()
              } else if (active) void editor.open(active)
            }}
          >
            {t('editor.retry')}
          </Button>
        </div>
      )}
      {filterOpen && <FilterBar />}
      <div className="flex min-h-0 flex-1">
        <FileFilmstrip
          preview={
            <div className="relative h-full w-full">
              <div
                role="status"
                className="pointer-events-none absolute inset-x-0 top-3 z-30 flex flex-col items-center gap-2 px-3"
              >
                <p
                  aria-hidden={!showLoading}
                  className={cn(
                    'glass-overlay absolute top-0 flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs text-white transition-[opacity,transform,visibility] duration-200 ease-out motion-reduce:transition-none motion-reduce:transform-none',
                    showLoading ? 'visible scale-100 opacity-100' : 'invisible scale-105 opacity-0'
                  )}
                >
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  {t('editor.loading')}
                </p>
                {editor.cropping && cropNotice && (
                  <p
                    className={cn(
                      'glass-overlay rounded-full px-3.5 py-1.5 text-xs text-white transition-[margin] duration-200 ease-out motion-reduce:transition-none',
                      showLoading && 'mt-9'
                    )}
                  >
                    {cropNotice.text}
                  </p>
                )}
              </div>
              {/* Always present, so turning the inversion on does not mount the preview again. */}
              <div className={cn('contents', inverted && '[&_canvas]:invert [&_img]:invert')}>
                {displayFile && editor.preview && doc && editor.cropping && !unavailable ? (
                  <CropPreview
                    preview={editor.preview}
                    recipe={doc.recipe}
                    locked={aspect !== 'free'}
                    inverted={inverted}
                    onDone={() => setCropping(false)}
                    onPaint={() => setPainted(true)}
                  />
                ) : previewFile ? (
                  <ZoomablePreview
                    key={file?.id}
                    file={previewFile}
                    naturalSize={naturalSize}
                    tile={editor.tile}
                    cache={editor.cache}
                    onCacheMiss={editor.uncache}
                    // A viewport asks for tiles only. The embedded preview keeps none, so the
                    // first render after the merge is a full preview.
                    onViewportChange={displayFile ? editor.setViewport : undefined}
                    onViewportMove={editor.holdPrefetch}
                    onPaint={(url) => {
                      setPainted(true)
                      setShownArea(
                        url === editor.preview?.url
                          ? `${editor.preview.sessionId}:${editor.previewGeometry}`
                          : null
                      )
                    }}
                    // Digits rate the photo, as in Lightroom. Click and +/- still zoom.
                    digitZoom={false}
                    onImagePoint={
                      mixPicking !== null && !unavailable
                        ? (x, y) => {
                            const output = mixPicking
                            setMixPickingState(null)
                            void editor.pickRawMix(x, y, output)
                          }
                        : picking && !unavailable
                          ? (x, y) => {
                              setPicking(false)
                              void editor.pickWhiteBalance(x, y)
                            }
                          : curvePicking && !unavailable
                            ? (x, y) => {
                                const pick = curveSample(x, y)
                                if (pick) useCurveQualifier.setState({ pick })
                              }
                            : qualifying && displayFile
                              ? qualifyPoint
                              : undefined
                    }
                    onImageHover={
                      curvePicking
                        ? (point) =>
                            useCurveQualifier.setState({
                              hover: point && !unavailable ? curveSample(point.x, point.y) : null
                            })
                        : undefined
                    }
                    onImageRegion={qualifying && displayFile ? qualify : undefined}
                    outline={displayFile ? scopeRegion : null}
                    selectionKey={shownArea}
                    onContextMenu={previewMenu}
                  />
                ) : cloudFile ? null : (
                  <div
                    role="status"
                    className="flex h-full items-center justify-center gap-2 text-xs text-tone-500"
                  >
                    {editor.loading || editor.rendering ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        <span className="sr-only">{t('editor.developing')}</span>
                      </>
                    ) : (
                      t('inspector.no_preview')
                    )}
                  </div>
                )}
              </div>
              {morph && displayFile && (
                <DevelopingPreview
                  key={`morph:${morph}`}
                  file={displayFile}
                  from={morph}
                  matching={false}
                  developing={editor.switching}
                  ready={!editor.switching}
                  onDone={() => setMorph(undefined)}
                />
              )}
              {cloudFile && (
                <DevelopingPreview
                  key={`developing:${cloudFile.id}:${editor.cropping}:${savedSourceMatches}`}
                  file={
                    editor.cropping || !savedSourceMatches
                      ? { ...cloudFile, edit: undefined, displayPreviewUrl: undefined }
                      : cloudFile
                  }
                  matching={savedMatches && !editor.cropping}
                  developing={editor.loading || editor.rendering}
                  ready={previewShown && painted}
                  onDone={() => setCondensing(undefined)}
                />
              )}
              <span role="status" className="sr-only">
                {loadingFile && (editor.loading || editor.rendering) ? t('editor.developing') : ''}
              </span>
              {displayFile && editor.before && (
                <span className="glass-overlay pointer-events-none absolute left-3 top-3 rounded-full px-3 py-1 text-xs text-white">
                  {t('editor.before')}
                </span>
              )}
            </div>
          }
        />
        {/* Crop mode keeps the panel open for its controls. */}
        {sidebarShown && (
          <ResizablePanel kind="editor">
            <div className="z-10 flex h-8 shrink-0 items-center justify-between gap-2 border-b border-ink/10 px-3 font-mono text-xs uppercase tracking-[0.12em] text-tone-400">
              {sidebarPage === 'edit' ? (
                <>
                  <div className="ml-0.5 flex min-w-0 items-center gap-1.5">
                    {currentFile && <PhotoInfo file={currentFile} />}
                  </div>
                  {scopeHidden && (
                    <button
                      type="button"
                      aria-label={t('editor.showScope')}
                      title={t('editor.showScope')}
                      onClick={showScope}
                      className="shrink-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/60"
                    >
                      <ColorScope {...scopeProps} compact />
                    </button>
                  )}
                </>
              ) : (
                <div className="flex items-center gap-1">
                  {/* Shifted so the arrow lines up with the section text below. */}
                  <Button
                    ref={sidebarBack}
                    variant="ghost"
                    size="icon"
                    className="-ml-1 h-6 w-6"
                    aria-label={t('editor.backToAdjustments')}
                    title={t('editor.backToAdjustments')}
                    onClick={() => navigateSidebar('edit')}
                  >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  <h2>{t(sidebarPage === 'emulsion' ? 'editor.profiles' : 'editor.paperStock')}</h2>
                </div>
              )}
            </div>
            <div
              role="status"
              aria-atomic="true"
              className="pointer-events-none absolute inset-x-0 top-11 z-30"
            >
              {editor.mixNotice && (
                <div className="glass-overlay pointer-events-auto flex items-start gap-2 rounded-xl px-3 py-3 text-xs leading-relaxed text-white">
                  <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                  <p className="min-w-0 flex-1 break-words">{editor.mixNotice}</p>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="-mr-1 -mt-1 h-7 w-7 shrink-0 text-white hover:bg-white/10 hover:text-white focus-visible:ring-white/70"
                    aria-label={t('button.close')}
                    title={t('button.close')}
                    onClick={() => useEditorStore.setState({ mixNotice: null })}
                  >
                    <X aria-hidden="true" className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </div>
            {/* The scroll padding keeps the focus out from under the stuck headers of a
                section and of a section in it, 80 px at most. */}
            <div
              ref={sidebarBody}
              className="min-h-0 flex-1 scroll-pt-20 overflow-x-hidden overflow-y-auto pb-3"
              onPointerDownCapture={() => (pointerFocus.current = true)}
              onKeyDownCapture={() => (pointerFocus.current = false)}
              onFocus={revealFocus}
            >
              {sidebarPage === 'paper' && doc && (
                <fieldset
                  disabled={unavailable || editor.before || !!cloudFile}
                  className="contents"
                >
                  <LookPicker kind="paper" recipe={doc.recipe} gallery />
                </fieldset>
              )}
              {sidebarPage !== 'edit' && doc && (
                <div hidden={sidebarPage !== 'emulsion'}>
                  <fieldset
                    disabled={unavailable || editor.before || !!cloudFile}
                    className="contents"
                  >
                    <EmulsionControls key={editor.session?.sessionId} recipe={doc.recipe} />
                  </fieldset>
                </div>
              )}
              <div hidden={sidebarPage !== 'edit'}>
                {doc && !editor.cropping && (
                  <fieldset
                    disabled={unavailable || editor.before || !!cloudFile}
                    className="block px-3 pt-3"
                  >
                    <LookPicker
                      kind="film"
                      recipe={doc.recipe}
                      onOpen={() => navigateSidebar('emulsion')}
                    />
                  </fieldset>
                )}
                {/* Crop mode has no scope. */}
                {!editor.cropping && (
                  <div ref={scopeBox} className="mt-3 border-y border-ink/10 p-3">
                    {/* The rules divide the scope from the look picker and the panel tabs. */}
                    <div className="mb-2 flex h-[15px] items-center justify-between gap-2">
                      {/* The row has the height of a section title. The buttons overflow it, and the menu text lines up with the section titles. */}
                      <ScopeMenu className="-ml-1.5" />
                      <ScopeSourceControls value={scopeSource} onChange={chooseScope} />
                    </div>
                    {/* While out of view, only the header scope renders. */}
                    <ColorScope {...scopeProps} paused={scopeHidden} />
                    {/* For screen readers only: it gives the keyboard instructions. */}
                    {qualifying && (
                      <p role="status" className="sr-only">
                        {t('editor.scopeQualifyHint')}
                      </p>
                    )}
                  </div>
                )}
                {doc && (
                  <>
                    {doc.storage === 'backup' && (
                      <p
                        role="status"
                        className="control-label px-4 py-1.5 text-tone-500"
                        title={doc.storagePath}
                      >
                        {t('editor.savedBackup')}
                      </p>
                    )}
                    {/* Without a render, the SFD RAW section of an X3I still works.
                        EditorControls keeps the other sections inert. */}
                    <fieldset
                      disabled={(unavailable && !x3iPending) || editor.before || !!cloudFile}
                      className="contents"
                    >
                      {editor.cropping ? (
                        <CropControls recipe={doc.recipe} aspect={aspect} setAspect={setAspect} />
                      ) : (
                        <EditorControls
                          recipe={doc.recipe}
                          picking={picking}
                          setPicking={setPicking}
                          mixPicking={mixPicking}
                          setMixPicking={setMixPicking}
                          onNavigate={navigateSidebar}
                        />
                      )}
                    </fieldset>
                  </>
                )}
              </div>
            </div>
          </ResizablePanel>
        )}
      </div>
    </div>
  )
  return <DevelopingCloud.Provider value={!!cloudFile}>{content}</DevelopingCloud.Provider>
}
