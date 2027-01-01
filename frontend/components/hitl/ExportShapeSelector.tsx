/**
 * The "sheets to include" radio group of the HITL export dialog, plus the
 * note shown when the analysis shape locks the other options.
 */
import type {ReactNode} from "react";

import {Label} from "@/components/ui/label";
import {RadioGroup, RadioGroupItem} from "@/components/ui/radio-group";
import {t} from "@/lib/copy";
import type {ExtractionExportShape} from "@/types/extraction-export";

const SHAPES: {
    value: ExtractionExportShape;
    label: string;
    description: string;
}[] = [
    {
        value: "complete",
        label: t("extraction", "exportShapeComplete"),
        description: t("extraction", "exportShapeCompleteDesc"),
    },
    {
        value: "dictionary",
        label: t("extraction", "exportShapeDictionary"),
        description: t("extraction", "exportShapeDictionaryDesc"),
    },
    {
        value: "publication",
        label: t("extraction", "exportShapePublication"),
        description: t("extraction", "exportShapePublicationDesc"),
    },
    {
        value: "analysis",
        label: t("extraction", "exportShapeAnalysis"),
        description: t("extraction", "exportShapeAnalysisDesc"),
    },
];

interface ExportShapeSelectorProps {
    shape: ExtractionExportShape;
    onChange: (shape: ExtractionExportShape) => void;
    /** Only a form whose questions can be chosen for the analysis has an analysis dataset. */
    hasAnalysis: boolean;
    /** What the person must know of the kind they chose. */
    children?: ReactNode;
}

export function ExportShapeSelector({shape, onChange, hasAnalysis, children}: ExportShapeSelectorProps) {
    return (
        <div className="space-y-3">
            <Label>{t("extraction", "exportShapeLabel")}</Label>
            <RadioGroup
                value={shape}
                onValueChange={(v) => onChange(v as ExtractionExportShape)}
                className="flex flex-col gap-2"
            >
                {SHAPES.filter((option) => hasAnalysis || option.value !== "analysis").map((option) => (
                    <div key={option.value} className="flex items-start space-x-2">
                        <RadioGroupItem
                            value={option.value}
                            id={`shape-${option.value}`}
                            className="mt-0.5"
                        />
                        <div className="space-y-0.5">
                            <Label
                                htmlFor={`shape-${option.value}`}
                                className="text-sm font-normal"
                            >
                                {option.label}
                            </Label>
                            <p className="text-xs text-muted-foreground">
                                {option.description}
                            </p>
                        </div>
                    </div>
                ))}
            </RadioGroup>
            {shape === "analysis" && (
                <p className="text-xs text-muted-foreground">
                    {t("extraction", "exportAnalysisLocked")}
                </p>
            )}
            {children}
        </div>
    );
}
