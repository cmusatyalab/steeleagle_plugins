package inferredmission

import (
	"math"

	"github.com/cmusatyalab/steeleagle_plugins/gcs/internal/ai/aiconfig"
)

const (
	sectionNonOverlapping = aiconfig.SectionNonOverlapping
	sectionSliding        = aiconfig.SectionSliding
	slidingVideoLimit     = 5
)

// Settings is Inferred Mission's settings, which the GCS's AI settings hold.
type Settings = aiconfig.InferredMission

// DefaultSettings is the settings Inferred Mission starts with.
func DefaultSettings() Settings {
	return aiconfig.DefaultInferredMission()
}

func withSectionDefault(s Settings) Settings {
	if s.SectionMode == "" {
		s.SectionMode = sectionNonOverlapping
	}
	return s
}

func stride(s Settings) float64 {
	if s.SectionMode == sectionSliding {
		return 1
	}
	return s.SectionSeconds
}

func sectionCount(s Settings, duration float64) int {
	if s.SectionMode == sectionSliding {
		return 1 + int(math.Ceil(math.Max(0, duration-s.SectionSeconds)))
	}
	return int(math.Ceil(duration / s.SectionSeconds))
}

func window(s Settings, index int, duration float64) (start, end float64) {
	start = float64(index-1) * stride(s)
	return start, math.Min(start+s.SectionSeconds, duration)
}
