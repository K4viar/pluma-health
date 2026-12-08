package br.com.medsuite.peplocal

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.facebook.react.modules.network.OkHttpClientProvider
import com.facebook.react.modules.websocket.WebSocketModule

class MainApplication : Application(), ReactApplication {
    override val reactHost: ReactHost by lazy {
        getDefaultReactHost(this, PackageList(this).packages.apply {
            add(HubPlatformPackage())
            add(CapturePrintPackage())
            add(OxynActivityPackage())
        })
    }

    override fun onCreate() {
        super.onCreate()
        OkHttpClientProvider.setOkHttpClientFactory {
            OkHttpClientProvider.createClientBuilder()
                .followRedirects(false)
                .followSslRedirects(false)
                .addInterceptor(HubCookies::guard)
                .cookieJar(HubCookies)
                .build()
        }
        WebSocketModule.setCustomClientBuilder { builder -> builder.cookieJar(HubCookies) }
        loadReactNative(this)
    }
}
