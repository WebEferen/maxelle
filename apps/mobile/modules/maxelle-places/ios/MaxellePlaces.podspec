Pod::Spec.new do |s|
  s.name           = 'MaxellePlaces'
  s.version        = '1.0.0'
  s.summary        = 'Reminders at places, watched by the system'
  s.license        = 'MIT'
  s.author         = 'Maxelle'
  s.homepage       = 'https://maxelle.ai'
  s.source         = { :git => '' }
  s.platforms      = { :ios => '16.4' }
  s.static_framework = true
  s.swift_version  = '5.9'
  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.swift'
end
