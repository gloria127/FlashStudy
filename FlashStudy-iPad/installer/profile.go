package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/xml"
	"fmt"
	"strings"
)

// A repeated install for the same Windows certificate replaces the profile.
func profileID(data []byte, label string) string {
	salted := append(append([]byte(nil), data...), label...)
	sum := sha256.Sum256(salted)
	sum[6] = (sum[6] & 15) | 80
	sum[8] = (sum[8] & 63) | 128
	return strings.ToUpper(fmt.Sprintf("%x-%x-%x-%x-%x", sum[:4], sum[4:6], sum[6:8], sum[8:10], sum[10:16]))
}

func (a *authority) configurationProfile() string {
	const format = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>PayloadType</key><string>Configuration</string>
	<key>PayloadVersion</key><integer>1</integer>
	<key>PayloadIdentifier</key><string>%s</string>
	<key>PayloadUUID</key><string>%s</string>
	<key>PayloadDisplayName</key><string>%s</string>
	<key>PayloadDescription</key><string>Сертификат для установки FlashStudy по HTTPS в домашней сети.</string>
	<key>PayloadRemovalDisallowed</key><false/>
	<key>PayloadContent</key>
	<array>
		<dict>
			<key>PayloadType</key><string>com.apple.security.root</string>
			<key>PayloadVersion</key><integer>1</integer>
			<key>PayloadIdentifier</key><string>%s.certificate</string>
			<key>PayloadUUID</key><string>%s</string>
			<key>PayloadDisplayName</key><string>%s</string>
			<key>PayloadCertificateFileName</key><string>FlashStudy-iPad.cer</string>
			<key>PayloadContent</key><data>%s</data>
		</dict>
	</array>
</dict>
</plist>
`
	var display bytes.Buffer
	_ = xml.EscapeText(&display, []byte(a.cert.Subject.CommonName))
	id := "local.flashstudy.ipad." + strings.ToLower(a.fingerprint()[:16])
	return fmt.Sprintf(format, id, profileID(a.cert.Raw, "profile"), display.String(), id,
		profileID(a.cert.Raw, "certificate"), display.String(), base64.StdEncoding.EncodeToString(a.cert.Raw))
}
