import {t} from '@/lib/copy';
import {
    EXTENSION_TO_FORMAT,
    FILE_FORMATS,
    FILE_UPLOAD_CONFIG,
    type FileFormat,
    MIME_TYPE_TO_FORMAT
} from './file-constants';

export interface FileValidationResult {
  valid: boolean;
  error?: string;
  file?: File;
  detectedFormat?: FileFormat;
}

/**
 * Detects file format from MIME type and extension
 */
export function detectFileFormat(file: File): FileFormat {
    // Try MIME type first
  if (file.type && MIME_TYPE_TO_FORMAT[file.type]) {
    return MIME_TYPE_TO_FORMAT[file.type];
  }

    // Fallback: detect by extension
  const extension = `.${file.name.split('.').pop()?.toLowerCase()}`;
  if (EXTENSION_TO_FORMAT[extension]) {
    return EXTENSION_TO_FORMAT[extension];
  }

    // If not detected, return OTHER
  return FILE_FORMATS.OTHER;
}

/**
 * Validates a file before upload
 */
export function validateFile(file: File | null): FileValidationResult {
  if (!file) {
    return {
      valid: false,
      error: t('articles', 'fileErrorNoFile')
    };
  }

    // Validate size
  if (file.size > FILE_UPLOAD_CONFIG.MAX_SIZE_BYTES) {
    return {
      valid: false,
      error: t('articles', 'fileErrorTooLarge').replace('{{max}}', String(FILE_UPLOAD_CONFIG.MAX_SIZE_MB))
    };
  }

    // Validate MIME type
  let isValidType = FILE_UPLOAD_CONFIG.ALLOWED_MIME_TYPES.includes(file.type);
  
  if (!isValidType) {
      // Validate by extension as fallback
    const extension = `.${file.name.split('.').pop()?.toLowerCase()}`;
    isValidType = FILE_UPLOAD_CONFIG.ALLOWED_EXTENSIONS.includes(extension);
    
    if (!isValidType) {
      return {
        valid: false,
          error: `${t('articles', 'fileErrorInvalidType')}. ${t('articles', 'fileErrorAllowedTypes').replace('{{types}}', FILE_UPLOAD_CONFIG.ALLOWED_EXTENSIONS.join(', '))}`
      };
    }
  }

    // Detect format automatically
  const detectedFormat = detectFileFormat(file);

  return {
    valid: true,
    file,
    detectedFormat
  };
}


const MAX_EXTENSION_LENGTH = 10;
const FALLBACK_EXTENSION = 'bin';

/**
 * The file's extension as a storage-safe token: lowercase letters and digits only,
 * bounded, `bin` when the name has none. A raw `split('.').pop()` can carry `%`, `#`,
 * `?`, spaces or a whole dotless filename into the key, and the server refuses keys
 * with escapes, query or fragment characters.
 */
function safeExtension(filename: string): string {
  if (!filename.includes('.')) return FALLBACK_EXTENSION;
  const raw = filename.split('.').pop() ?? '';
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, MAX_EXTENSION_LENGTH);
  return cleaned || FALLBACK_EXTENSION;
}

/**
 * Generates a unique, safe storage key
 */
export function generateStorageKey(
  projectId: string,
  articleId: string,
  filename: string
): string {
  const timestamp = Date.now();
  const randomString = Math.random().toString(36).substring(2, 11);
  const safeFilename = `${timestamp}-${randomString}.${safeExtension(filename)}`;
  
  return `${projectId}/${articleId}/${safeFilename}`;
}

/**
 * Formats file size for display
 */
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 Bytes';
  
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

