import Editor from '@monaco-editor/react'

interface Props {
  value: string
  onChange: (value: string) => void
  height?: number | string
}

/** Monaco-based XML editor with syntax highlighting. */
export default function XmlEditor({ value, onChange, height = 460 }: Props) {
  return (
    <Editor
      height={height}
      defaultLanguage="xml"
      value={value}
      onChange={(v) => onChange(v ?? '')}
      options={{
        minimap: { enabled: false },
        wordWrap: 'on',
        fontSize: 13,
        scrollBeyondLastLine: false,
        tabSize: 2,
        automaticLayout: true,
      }}
    />
  )
}
