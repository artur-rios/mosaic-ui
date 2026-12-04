# Credential Manager finds its Google Play services provider by reflection: the release build's shrinking keeps it
# (Android's Credential Manager guide).
-if class androidx.credentials.CredentialManager
-keep class androidx.credentials.playservices.** {
  *;
}
