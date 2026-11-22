import { ClipboardEvent, DragEvent, useRef, useState } from 'react';
import { apiForm } from '../api';

export interface DescriptionToken {
  kind: 'text' | 'image';
  value: string;
  alt?: string;
  rawMatch?: string;
}

/**
 * Ürün açıklamalarındaki Markdown (![alt](url)) ve Hepsiburada HTML (<img src="...">) görsellerini
 * güvenli ve sıralı parçalara ayırır.
 */
export function parseDescriptionTokens(content?: string | null): DescriptionToken[] {
  if (!content) return [];
  const tokenRegex = /!\[([^\]]*)\]\(([^)\s]+)\)|<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi;
  const tokens: DescriptionToken[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(content)) !== null) {
    if (match.index > lastIdx) {
      const textPart = content.slice(lastIdx, match.index);
      if (textPart) tokens.push({ kind: 'text', value: textPart });
    }
    const mdAlt = match[1];
    const mdUrl = match[2];
    const htmlUrl = match[3];
    const url = (mdUrl || htmlUrl || '').trim();
    if (url && (/^https?:\/\//i.test(url) || url.startsWith('/api/catalog/media/'))) {
      tokens.push({
        kind: 'image',
        value: url,
        alt: mdAlt?.trim() || 'Ürün Açıklama Görseli',
        rawMatch: match[0],
      });
    }
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < content.length) {
    const rest = content.slice(lastIdx);
    if (rest) tokens.push({ kind: 'text', value: rest });
  }
  return tokens;
}

export function RichDescription({ content }: { content?: string | null }) {
  const tokens = parseDescriptionTokens(content);
  if (tokens.length === 0) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
      {tokens.map((tok, i) =>
        tok.kind === 'image' ? (
          <div key={i} style={{ margin: '4px 0' }}>
            <a href={tok.value} target="_blank" rel="noreferrer" title="Görseli yeni sekmede aç">
              <img
                src={tok.value}
                alt={tok.alt || 'Açıklama Görseli'}
                style={{
                  maxWidth: '100%',
                  maxHeight: 420,
                  objectFit: 'contain',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: '#fff',
                  padding: 4,
                  display: 'block',
                }}
              />
            </a>
          </div>
        ) : (
          <div key={i} style={{ whiteSpace: 'pre-wrap' }}>
            {tok.value.trim()}
          </div>
        ),
      )}
    </div>
  );
}

export function DescriptionEditor({
  value,
  onChange,
  rows = 5,
  placeholder = 'Ürün detayları, teknik özellikler... Görselleri buraya sürükleyip bırakabilir veya yapıştırabilirsiniz.',
}: {
  value: string;
  onChange: (next: string) => void;
  rows?: number;
  placeholder?: string;
}) {
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState('');
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [imgUrl, setImgUrl] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const insertImageMarkdown = (urls: string[]) => {
    if (urls.length === 0) return;
    const snippets = urls.map((u) => `![Açıklama Görseli](${u})`).join('\n');
    const el = textareaRef.current;
    if (el && typeof el.selectionStart === 'number') {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const prefix = value.slice(0, start);
      const suffix = value.slice(end);
      const sepBefore = prefix && !prefix.endsWith('\n') ? '\n' : '';
      const sepAfter = suffix && !suffix.startsWith('\n') ? '\n' : '';
      onChange(`${prefix}${sepBefore}${snippets}${sepAfter}${suffix}`);
    } else {
      const sep = value.trim() ? '\n\n' : '';
      onChange(`${value}${sep}${snippets}`);
    }
  };

  const uploadFiles = async (files: FileList | File[]) => {
    const imgFiles = Array.from(files).filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name));
    if (imgFiles.length === 0) {
      setUploadErr('Lütfen yalnızca PNG, JPG, JPEG, WEBP veya GIF görsel dosyası seçin.');
      return;
    }
    setUploading(true);
    setUploadErr('');
    try {
      const urls: string[] = [];
      for (const file of imgFiles) {
        const fd = new FormData();
        fd.append('file', file);
        const res = await apiForm<{ url: string }>('/catalog/media/upload', fd);
        urls.push(res.url);
      }
      insertImageMarkdown(urls);
    } catch (err) {
      setUploadErr((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    if (e.dataTransfer?.files?.length) {
      uploadFiles(e.dataTransfer.files);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      const hasImg = Array.from(files).some((f) => f.type.startsWith('image/'));
      if (hasImg) {
        e.preventDefault();
        uploadFiles(files);
      }
    }
  };

  const attachedImages = parseDescriptionTokens(value).filter((t) => t.kind === 'image');

  const removeImageToken = (rawMatch?: string) => {
    if (!rawMatch) return;
    const next = value.replace(rawMatch, '').replace(/\n{3,}/g, '\n\n').trim();
    onChange(next);
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.length) uploadFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="sm"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? 'Görsel Yükleniyor…' : '📎 Görsel Ekle (Dosya / Ek)'}
          </button>
          <button
            type="button"
            className="sm"
            onClick={() => setShowUrlInput((s) => !s)}
          >
            🔗 Görsel URL Ekle
          </button>
        </div>
        <span
          style={{
            fontSize: 12,
            fontWeight: 500,
            color: value.trim().length >= 10 ? 'var(--ok)' : 'var(--warn)',
          }}
        >
          {value.trim().length} / 10 karakter {value.trim().length >= 10 ? '✓' : '(E-ticaret için en az 10)'}
        </span>
      </div>

      {showUrlInput && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
          <input
            type="url"
            value={imgUrl}
            onChange={(e) => setImgUrl(e.target.value)}
            placeholder="https://.../aciklama-gorsel.jpg"
            style={{ flex: 1 }}
          />
          <button
            type="button"
            className="sm primary"
            onClick={() => {
              if (imgUrl.trim()) {
                insertImageMarkdown([imgUrl.trim()]);
                setImgUrl('');
                setShowUrlInput(false);
              }
            }}
          >
            Ekle
          </button>
        </div>
      )}

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        style={{
          border: dragging ? '2px dashed #2563eb' : '1px dashed var(--border)',
          borderRadius: 8,
          padding: 4,
          background: dragging ? '#eff6ff' : 'transparent',
          transition: 'all 0.15s ease',
        }}
      >
        <textarea
          ref={textareaRef}
          rows={rows}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onPaste={handlePaste}
          placeholder={placeholder}
          style={{ width: '100%', boxSizing: 'border-box' }}
        />
        <div className="muted" style={{ fontSize: 11.5, padding: '4px 6px' }}>
          İpucu: Hepsiburada&apos;daki gibi açıklamaya görselleri doğrudan <strong>sürükleyip bırakabilir</strong>, ekran görüntüsü yapıştırabilir veya &quot;Görsel Ekle&quot; butonunu kullanabilirsiniz.
        </div>
      </div>

      {uploadErr && <div className="error" style={{ marginTop: 6 }}>{uploadErr}</div>}

      {attachedImages.length > 0 && (
        <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {attachedImages.map((img, i) => (
            <div
              key={`${img.value}-${i}`}
              style={{
                position: 'relative',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 4,
                background: '#fff',
              }}
            >
              <img
                src={img.value}
                alt={img.alt || 'Görsel'}
                style={{ width: 72, height: 72, objectFit: 'contain', display: 'block' }}
              />
              <button
                type="button"
                onClick={() => removeImageToken(img.rawMatch)}
                title="Bu görseli açıklamadan kaldır"
                style={{
                  position: 'absolute',
                  top: -6,
                  right: -6,
                  width: 20,
                  height: 20,
                  borderRadius: 999,
                  padding: 0,
                  lineHeight: '18px',
                  fontSize: 12,
                  background: '#ef4444',
                  color: '#fff',
                  border: 'none',
                  cursor: 'pointer',
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
