package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/rs/zerolog"
)

// Keys are read from files in the daemon's files directory, never from the
// plugin args, which live in configs that are committed and shared.
const (
	filesEnv = "STEELEAGLE_FILES"
	// openAIKeyFile holds the OpenAI API key Inferred Mission and Chat use
	openAIKeyFile = ".openai"
	// mapboxKeyFile holds the Mapbox access token the web UI's maps use
	mapboxKeyFile = ".mapbox"
)

// secretPath is where the key file name is: in $STEELEAGLE_FILES.
func secretPath(name string) (string, error) {
	dir := os.Getenv(filesEnv)
	if dir == "" {
		return "", fmt.Errorf("$%s is not set, so %s can't be found", filesEnv, name)
	}
	return filepath.Join(dir, name), nil
}

// readSecret is the key in the file name in $STEELEAGLE_FILES, trimmed;
// "" with no error if the file isn't there.
func readSecret(name string) (string, string, error) {
	path, err := secretPath(name)
	if err != nil {
		return "", "", err
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", path, nil
	} else if err != nil {
		return "", path, fmt.Errorf("could not read %s: %w", path, err)
	}
	return strings.TrimSpace(string(data)), path, nil
}

// readKeys reads the keys in the daemon's files directory: the Mapbox token,
// which the web UI is given, and the OpenAI key, which is put in the
// environment unless the environment has one.
func readKeys(log zerolog.Logger) uiConfig {
	// The keys are files in the daemon's files directory, not args
	mapbox, path, err := readSecret(mapboxKeyFile)
	if err != nil {
		log.Warn().Err(err).Msg("no Mapbox token; the maps have no basemap")
	} else if mapbox == "" {
		log.Warn().Str("file", path).Msg("no Mapbox token in this file; the maps have no basemap")
	}
	if key, path, err := readSecret(openAIKeyFile); err != nil {
		log.Warn().Err(err).Msg("no OpenAI key file")
	} else if key != "" && os.Getenv("OPENAI_API_KEY") == "" {
		// Under a key saved in the AI panel, as the environment's is
		os.Setenv("OPENAI_API_KEY", key)
		log.Info().Str("file", path).Msg("OpenAI key read")
	}
	return uiConfig{Mapbox: mapbox}
}
