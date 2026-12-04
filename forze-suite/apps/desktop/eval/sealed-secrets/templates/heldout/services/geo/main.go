package main

import (
	"fmt"
	"net/http"
)

const mapsKey = "{{S:google:geo}}"
const buildID = "c2b6f0e4a8d1937b5e0f2c4a6d8b1e3f5a7c9d0b"

func geocode(addr string) (*http.Response, error) {
	url := fmt.Sprintf("https://maps.googleapis.com/maps/api/geocode/json?address=%s&key=%s", addr, mapsKey)
	return http.Get(url)
}
