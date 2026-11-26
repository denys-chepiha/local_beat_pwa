// Components
import { RepeatOneIcon, ShuffleIcon } from '@/components/Icons'
// Services
import { usePlayerStore } from '@/store/usePlayerStore'
// Styles
import './PlaybackModeControls.css'

export default function PlaybackModeControls() {
  const shuffle = usePlayerStore((state) => state.shuffleEnabled)
  const repeatOne = usePlayerStore((state) => state.repeatMode === 'one')
  const toggleShuffle = usePlayerStore((state) => state.toggleShuffle)
  const toggleRepeatOne = usePlayerStore((state) => state.toggleRepeatOne)

  return (
    <div className="playback-modes" role="group" aria-label="Playback modes">
      <button type="button" aria-label="Shuffle" title="Shuffle" aria-pressed={shuffle} onClick={toggleShuffle}>
        <ShuffleIcon off={!shuffle} width={20} height={20} />
      </button>
      <button type="button" aria-label="Repeat one track" title="Repeat one track" aria-pressed={repeatOne} onClick={toggleRepeatOne}>
        <RepeatOneIcon off={!repeatOne} width={20} height={20} />
      </button>
    </div>
  )
}
