import {useRef, useState} from 'react';
import {Input} from '@/components/ui/input';
import {t} from '@/lib/copy';
import {isOtherObject, OTHER_OPTION_VALUE} from '@/lib/validations/selectOther';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue,} from '@/components/ui/select';
import type {OptionItem} from '@/lib/extraction/options';

interface SelectWithOtherProps {
  options: OptionItem[];
  value: string | { selected: 'other'; other_text: string } | null;
  onChange: (val: string | { selected: 'other'; other_text: string } | null) => void;
  allowOther?: boolean;
  otherLabel?: string | null;
  otherPlaceholder?: string | null;
  disabled?: boolean;
  placeholder?: string;
  /** Styles each box, not the pair: a height here is the height of one control. */
  className?: string;
  ariaLabel?: string;
}

export function SelectWithOther(props: SelectWithOtherProps) {
    const {
        options,
        value,
        onChange,
        allowOther = false,
        otherLabel = t('common', 'otherSpecify'),
        otherPlaceholder,
        disabled,
        placeholder,
        className
    } = props;

    // Detect if "Other" is selected (accepts empty other_text to show input immediately)
  const isOtherSelected = !allowOther || !value ? false : isOtherObject(value);

  const [internalOtherText, setInternalOtherText] = useState(() =>
    isOtherSelected && isOtherObject(value) ? (value as any).other_text || '' : '',
  );

  // Keep internalOtherText mirroring the controlled value
  // (adjust-during-render instead of an effect to avoid cascading renders).
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    if (isOtherSelected && isOtherObject(value)) {
      const currentText = (value as any).other_text || '';
      if (currentText !== internalOtherText) {
        setInternalOtherText(currentText);
      }
    } else if (!isOtherSelected && internalOtherText !== '') {
      setInternalOtherText('');
    }
  }

  const otherInput = useRef<HTMLInputElement>(null);

  const handleSelect = (val: string) => {
    if (allowOther && val === OTHER_OPTION_VALUE) {
      // Even with no text yet, so the box to type it in shows at once.
      const newValue = { selected: 'other' as const, other_text: internalOtherText || '' };
      onChange(newValue);
        // Ensure internalOtherText is in sync
      if (!internalOtherText) {
        setInternalOtherText('');
      }
    } else {
      onChange(val);
    }
  };

  const effectiveValue = isOtherSelected ? OTHER_OPTION_VALUE : (typeof value === 'string' ? value : (value as any) || '');

  return (
    <div className="space-y-2">
      <Select value={(effectiveValue as any) || ''} onValueChange={handleSelect} disabled={disabled}>
        <SelectTrigger aria-label={props.ariaLabel} className={className}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent
          onCloseAutoFocus={(event) => {
            // "Other" was just chosen: the next thing to do is type it.
            if (otherInput.current?.value !== '') return;
            event.preventDefault();
            otherInput.current.focus();
          }}
        >
          {options.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              {opt.label}
            </SelectItem>
          ))}
            {allowOther &&
                <SelectItem value={OTHER_OPTION_VALUE}>{otherLabel || t('common', 'otherSpecify')}</SelectItem>}
        </SelectContent>
      </Select>

      {allowOther && isOtherSelected && (
        <Input
          ref={otherInput}
          aria-label={otherLabel || t('common', 'otherSpecify')}
          className={className}
          value={internalOtherText}
          onChange={(e) => {
            const text = e.target.value;
            setInternalOtherText(text);
            onChange({ selected: 'other', other_text: text });
          }}
          placeholder={otherPlaceholder || t('common', 'typeHere')}
          disabled={disabled}
        />
      )}
    </div>
  );
}



