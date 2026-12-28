import { useState } from 'react'
import { ArrowRight, Armchair, FolderOpen, Package, RefreshCw, Save, type LucideIcon } from 'lucide-react'
import { desktop } from './transport'
import { panel, type Panel } from './state'
import { useUpdates } from './Desktop'
import { Modal } from './ui'

type Topic = {
  name: string
  icon: LucideIcon
  title: string
  steps: string[]
  destination: Panel
}

export function Guide({ close, setup = false }: { close: () => void; setup?: boolean }) {
  const configured = useUpdates((s) => s.configured)
  const [index, choose] = useState(setup ? 0 : 1)
  const topics: Topic[] = [
    {
      name: 'Furniture packs',
      icon: Package,
      title: 'Where are the furniture files?',
      steps: [
        'A pack holds the models and pictures for your cafe. If you already have a pack, find its catalog.json file. Unzip the pack first if needed.',
        desktop
          ? 'Select Choose prepared folder and pick the folder containing catalog.json. Use Relink if you moved a folder. To keep an existing pack and add another, use Add folder.'
          : 'In Assets, select Add folder and enter the path to the folder containing catalog.json on the computer running BlueCafe.',
        'Select Verify files. Check how many items are available, then select Apply folders.',
      ],
      destination: 'Assets',
    },
    {
      name: 'Your first cafe',
      icon: Armchair,
      title: 'Make an example your own',
      steps: [
        'Open Presets, choose Examples and select a cafe. The example gives you a furnished room to work with.',
        'In Furnish, search for a chair and select it. Move the pointer over an empty spot. Press R to turn the chair, then click to place it.',
        'Press Esc to finish placing furniture. Open the BlueCafe menu and choose Save a copy. Find your room in Presets under My cafes.',
      ],
      destination: 'Presets',
    },
    {
      name: 'Saving and recovery',
      icon: Save,
      title: 'Keep a copy of your work',
      steps: [
        'Use Save to keep editing the same cafe. To try a different design, choose Save a copy from the BlueCafe menu first.',
        'Use Export layout to back up the design. Keep the furniture pack separately. You need both to see the same room on another computer.',
        'After an unexpected close, choose Restore to recover your work. If you choose Later, automatic recovery pauses. Open Settings and choose Review recovery to resume.',
      ],
      destination: 'Settings',
    },
    {
      name: 'Updates',
      icon: RefreshCw,
      title: 'Update the app or the furniture?',
      steps: [
        !desktop
          ? 'Your browser uses the version running on the BlueCafe server. Reload this page after the server is updated.'
          : setup
            ? 'Finish setup, then open Settings and look under About to see how this version receives app updates.'
            : configured
              ? 'In Settings under About, choose Check for updates. Save your cafe before you choose Update and restart.'
              : 'This version needs a manual update. Save your cafe, close BlueCafe and get the newer app from the same source. Keep your pack and library folders.',
        'For new furniture, open Assets. If Check for new furniture is available, use it to look for new items. Otherwise, add an updated pack folder.',
        'If furniture disappears, check that the pack folder is still accessible. Select Verify files to check the files you already have.',
      ],
      destination: desktop ? 'Settings' : 'Assets',
    },
  ]
  if (desktop)
    topics.push({
      name: 'Moving from v1',
      icon: FolderOpen,
      title: 'Bring your old cafes with you',
      steps: [
        'Choose Migrate cafes. If BlueCafe asks for a profile, select the folder containing settings.json from your old installation.',
        'Review the cafes and pack folders, then choose Migrate. BlueCafe copies your saves and leaves the originals in place.',
        'Keep the old furniture folders. If you moved one, open Assets and use Relink to point to its new location.',
      ],
      destination: 'Settings',
    })
  const topic = topics[index]
  return (
    <Modal title="BlueCafe guide" close={close}>
      <div className="guide">
        <div className="guide-topics">
          {topics.map(({ name, icon: Icon }, i) => (
            <button key={name} aria-pressed={index === i} onClick={() => choose(i)}>
              <Icon />
              {name}
            </button>
          ))}
        </div>
        <div className="guide-page" aria-live="polite">
          <h3>{topic.title}</h3>
          <ol>
            {topic.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          {index === 0 && (
            <p>
              <strong>No pack yet?</strong>{' '}
              {desktop && setup
                ? 'If Download assets is available, choose a region and select Preview download. Review the size and confirm the download. Select Use downloaded assets after verification. You can also use Migrate cafes to bring over a v1 pack.'
                : 'Ask the person who shared the cafe for a compatible pack you can use. A layout file alone only stores the design.'}
            </p>
          )}
          <button
            className="control primary"
            onClick={() => {
              close()
              if (!setup) panel(topic.destination)
            }}
          >
            {setup ? 'Back to setup' : 'Open ' + topic.destination} <ArrowRight />
          </button>
        </div>
      </div>
    </Modal>
  )
}
